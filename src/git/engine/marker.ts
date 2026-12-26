// The file Vault Sync for Git leaves in a repository it encrypted. Smart Sync can't read such a
// repository, but it must recognise one, so it never mixes readable and encrypted files.
export const MARKER_PATH = ".vault-sync/encryption.json";
