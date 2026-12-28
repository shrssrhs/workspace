use std::{env, fs, path::PathBuf};

fn main() {
    let dir = PathBuf::from("../../web/src/logos");
    println!("cargo:rerun-if-changed={}", dir.display());
    let mut entries = Vec::new();
    for file in fs::read_dir(dir).unwrap() {
        let path = file.unwrap().path();
        if path.extension().and_then(|x| x.to_str()) == Some("png") {
            let name = path.file_stem().unwrap().to_str().unwrap();
            entries.push(format!(
                "({name:?}, include_bytes!({:?}).as_slice())",
                path.canonicalize().unwrap()
            ));
        }
    }
    entries.sort();
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("logos.rs");
    fs::write(output, format!("&[{}]", entries.join(",\n"))).unwrap();
}
