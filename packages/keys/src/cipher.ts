/** The only file that knows which encryption is used. Loaded on demand because the library is slow to start. */
export interface Cipher {
  newIdentity(): Promise<string>;
  /** Public half of an identity: can lock, cannot open. */
  recipientOf(identity: string): Promise<string>;
  lock(text: string, recipients: string[]): Promise<string>;
  open(locked: string, identity: string): Promise<string>;
  lockWithPassword(text: string, password: string): Promise<string>;
  openWithPassword(locked: string, password: string): Promise<string>;
}

export async function loadCipher(): Promise<Cipher> {
  const age = await import('age-encryption');
  const finish = async (e: InstanceType<typeof age.Encrypter>, text: string): Promise<string> => age.armor.encode(await e.encrypt(text));
  return {
    newIdentity: () => age.generateX25519Identity(),
    recipientOf: (identity) => age.identityToRecipient(identity),
    async lock(text, recipients) {
      const e = new age.Encrypter();
      for (const r of recipients) e.addRecipient(r);
      return finish(e, text);
    },
    async open(locked, identity) {
      const d = new age.Decrypter();
      d.addIdentity(identity);
      return d.decrypt(age.armor.decode(locked), 'text');
    },
    async lockWithPassword(text, password) {
      const e = new age.Encrypter();
      e.setPassphrase(password);
      return finish(e, text);
    },
    async openWithPassword(locked, password) {
      const d = new age.Decrypter();
      d.addPassphrase(password);
      return d.decrypt(age.armor.decode(locked), 'text');
    }
  };
}
