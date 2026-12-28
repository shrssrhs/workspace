use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, ptr};
use windows_sys::Win32::{
    Foundation::{ERROR_NOT_FOUND, GetLastError, LocalFree},
    Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
        CredReadW, CredWriteW,
    },
    Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    },
};
use zeroize::{Zeroize, Zeroizing};

pub type Result<T> = std::result::Result<T, &'static str>;
pub const VAULT_ERROR: &str = "Нет доступа к диспетчеру учётных данных Windows.";

fn target() -> Vec<u16> {
    #[cfg(test)]
    let name = format!("Workspace.Native.Test.{}", std::process::id());
    #[cfg(not(test))]
    let name = "Workspace.Native.OpenRouter";
    name.encode_utf16().chain([0]).collect()
}

pub fn key() -> Result<Option<Zeroizing<String>>> {
    let mut raw = ptr::null_mut();
    // Windows supplies one allocation for the credential and its blob.
    unsafe {
        if CredReadW(target().as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) == 0 {
            return if GetLastError() == ERROR_NOT_FOUND {
                Ok(None)
            } else {
                Err(VAULT_ERROR)
            };
        }
        let cred = &*raw;
        let value =
            if cred.CredentialBlob.is_null() || !(1..=400).contains(&cred.CredentialBlobSize) {
                Err(VAULT_ERROR)
            } else {
                let bytes = std::slice::from_raw_parts_mut(
                    cred.CredentialBlob,
                    cred.CredentialBlobSize as usize,
                );
                let s = std::str::from_utf8(bytes)
                    .map(|s| Some(Zeroizing::new(s.to_owned())))
                    .map_err(|_| VAULT_ERROR);
                bytes.zeroize();
                s
            };
        CredFree(raw.cast());
        value
    }
}

pub fn save_key(value: &str) -> Result<()> {
    if value.is_empty() || value.len() > 400 {
        return Err(VAULT_ERROR);
    }
    let mut name = target();
    let mut data = Zeroizing::new(value.as_bytes().to_vec());
    let cred = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: name.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        CredentialBlob: data.as_mut_ptr(),
        CredentialBlobSize: data.len() as u32,
        ..Default::default()
    };
    // Credential Manager copies both buffers synchronously, without domain roaming.
    if unsafe { CredWriteW(&cred, 0) } == 0 {
        Err(VAULT_ERROR)
    } else {
        Ok(())
    }
}

pub fn remove_key() -> Result<()> {
    unsafe {
        if CredDeleteW(target().as_ptr(), CRED_TYPE_GENERIC, 0) != 0
            || GetLastError() == ERROR_NOT_FOUND
        {
            Ok(())
        } else {
            Err(VAULT_ERROR)
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Message {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<String>,
    #[serde(default)]
    pub alternative: bool,
    pub user: bool,
    pub text: String,
    pub complete: bool,
    pub label: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Chat {
    #[serde(default)]
    pub archived: bool,
    #[serde(deserialize_with = "model_id")]
    pub model: String,
    pub messages: Vec<Message>,
}

impl Default for Chat {
    fn default() -> Self {
        Self {
            archived: false,
            model: "openrouter/free".into(),
            messages: vec![],
        }
    }
}

// Decode 0.1 histories by their original index, never by the live catalog order.
fn model_id<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<String, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Saved {
        Id(String),
        Legacy(usize),
    }
    Ok(match Saved::deserialize(d)? {
        Saved::Id(id) => id,
        Saved::Legacy(i) => [
            "openrouter/free",
            "openai/gpt-4.1-mini",
            "meta-llama/llama-3.3-70b-instruct",
            "mistralai/mistral-small-3.2-24b-instruct",
        ]
        .get(i)
        .unwrap_or(&"unknown")
        .to_string(),
    })
}

impl Chat {
    pub fn title(&self) -> String {
        self.messages
            .first()
            .map(|m| {
                m.text
                    .lines()
                    .next()
                    .unwrap_or("")
                    .chars()
                    .take(44)
                    .collect()
            })
            .unwrap_or_else(|| "Новый чат".into())
    }
}

const FILE_ERROR: &str = "История недоступна. Проверьте профиль Windows и свободное место.";
const LIMIT: usize = 32 * 1024 * 1024;

fn path() -> Result<PathBuf> {
    let dir =
        PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(FILE_ERROR)?).join("WorkspaceNative");
    fs::create_dir_all(&dir).map_err(|_| FILE_ERROR)?;
    Ok(dir.join("history.dpapi"))
}

fn protect(data: &mut [u8], encrypt: bool) -> Result<Zeroizing<Vec<u8>>> {
    if data.is_empty() || data.len() > LIMIT {
        return Err(FILE_ERROR);
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_mut_ptr(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // DPAPI allocates the output with LocalAlloc. Copy and wipe it before freeing.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.pbData.is_null() {
            return Err(FILE_ERROR);
        }
        let slice = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let bytes = Zeroizing::new(slice.to_vec());
        slice.zeroize();
        LocalFree(out.pbData.cast());
        Ok(bytes)
    }
}

pub fn favorites() -> Vec<String> {
    path()
        .ok()
        .and_then(|p| fs::read(p.with_file_name("favorites.json")).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
pub fn store_favorites(ids: &[String]) -> Result<()> {
    fs::write(
        path()?.with_file_name("favorites.json"),
        serde_json::to_vec(ids).map_err(|_| FILE_ERROR)?,
    )
    .map_err(|_| FILE_ERROR)
}
pub fn load() -> Result<Vec<Chat>> {
    let file = path()?;
    if !file.try_exists().map_err(|_| FILE_ERROR)? {
        return Ok(vec![]);
    }
    if fs::metadata(&file).map_err(|_| FILE_ERROR)?.len() > LIMIT as u64 {
        return Err(FILE_ERROR);
    }
    let mut bytes = fs::read(file).map_err(|_| FILE_ERROR)?;
    serde_json::from_slice(&protect(&mut bytes, false)?).map_err(|_| FILE_ERROR)
}

pub fn save(history: &[Chat]) -> Result<()> {
    let file = path()?;
    let mut json = Zeroizing::new(serde_json::to_vec(history).map_err(|_| FILE_ERROR)?);
    let bytes = protect(&mut json, true)?;
    if bytes.len() > LIMIT {
        return Err(FILE_ERROR);
    }
    let tmp = file.with_extension("tmp");
    fs::write(&tmp, &*bytes).map_err(|_| FILE_ERROR)?;
    fs::rename(tmp, file).map_err(|_| FILE_ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_protection_round_trip() {
        let mut plain = b"private test conversation".to_vec();
        let mut sealed = protect(&mut plain, true).unwrap();
        assert_ne!(*sealed, plain);
        assert_eq!(*protect(&mut sealed, false).unwrap(), plain);
    }

    #[test]
    fn credential_round_trip_uses_isolated_entry() {
        assert!(key().unwrap().is_none());
        save_key("offline fixture").unwrap();
        let result = key();
        remove_key().unwrap();
        assert_eq!(result.unwrap().unwrap().as_str(), "offline fixture");
        assert!(key().unwrap().is_none());
    }
}
