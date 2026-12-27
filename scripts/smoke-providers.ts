import { PROVIDERS, discoverLocal } from '../server/src/catalog.ts';
import { validateProviderKey } from '../server/src/providers/chat.ts';
for (const rt of await discoverLocal()) console.log(rt.label, rt.status, rt.models.length);
for (const p of PROVIDERS)
  console.log(
    p.label,
    !p.serverKey ? 'missing key' : (await validateProviderKey(p.id, p.serverKey)).ok ? 'ok' : 'failed',
  );
