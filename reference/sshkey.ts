/**
 * A tenant's SSH key (ed25519), generated inside the Worker with WebCrypto. The private key comes out in OpenSSH format
 * ("openssh-key-v1", unencrypted), which ssh2 reads; the public key as an authorized_keys line. Store the private key only
 * in Durable Object storage (or the vault); never return it to a client. No dependencies: test with node.
 */

const enc = new TextEncoder()
const u32 = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of parts) out.set(p, (i += p.length) - p.length)
  return out
}
const str = (b: Uint8Array | string) => {
  const x = typeof b === "string" ? enc.encode(b) : b
  return cat(u32(x.length), x)
}
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0))

export type KeyPair = { privateKey: string; publicKey: string }

/** The public blob ("ssh-ed25519" + 32 bytes) in SSH wire format. */
const publicBlob = (pub: Uint8Array) => cat(str("ssh-ed25519"), str(pub))

export function openssh(seed: Uint8Array, pub: Uint8Array, comment: string): KeyPair {
  const blob = publicBlob(pub)
  const check = crypto.getRandomValues(new Uint8Array(4))
  let priv = cat(check, check, str("ssh-ed25519"), str(pub), str(cat(seed, pub)), str(comment))
  const pad = (8 - (priv.length % 8)) % 8
  priv = cat(priv, Uint8Array.from({ length: pad }, (_, i) => i + 1))
  const body = cat(enc.encode("openssh-key-v1\0"), str("none"), str("none"), str(new Uint8Array(0)), u32(1), str(blob), str(priv))
  const lines = b64(body).match(/.{1,70}/g) ?? []
  return {
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines.join("\n")}\n-----END OPENSSH PRIVATE KEY-----\n`,
    publicKey: `ssh-ed25519 ${b64(blob)} ${comment}`,
  }
}

/** A new key pair; `comment` ends the public line (e.g. "app-<tenant>"), so it can be found and removed later. */
export async function newKey(comment: string): Promise<KeyPair> {
  const k = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
  const jwk = (await crypto.subtle.exportKey("jwk", k.privateKey)) as JsonWebKey
  return openssh(unb64url(jwk.d!), unb64url(jwk.x!), comment)
}

/** SHA256 fingerprint of a host key, as OpenSSH prints it ("SHA256:..." without "="). */
export async function fingerprint(hostKey: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", hostKey as Uint8Array<ArrayBuffer>))
  return "SHA256:" + b64(h).replace(/=+$/, "")
}
