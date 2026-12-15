/** A server challenge scoped to this binding attempt or certificate recovery. */
export type FactoryProofRequest = {
  purpose: 'bind' | 'recover';
  /** Exactly 32 bytes as lowercase hexadecimal. */
  challenge: string;
};
