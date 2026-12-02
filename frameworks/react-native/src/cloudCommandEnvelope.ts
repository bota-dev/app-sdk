/** Opaque device-specific ciphertext and authenticated API response metadata. */
export type CloudCommandEnvelope = {
  profile: 'command-grant-v1';
  commandId: string;
  serialNumber: string;
  grantBlob: string;
  expiresAt: string;
};
