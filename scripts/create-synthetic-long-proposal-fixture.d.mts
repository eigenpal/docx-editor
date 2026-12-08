/** The synthetic proposal package as bytes; see `create-synthetic-long-proposal-fixture.mjs`. */
export declare function buildSyntheticProposal(options?: {
  readonly controls?: boolean;
  readonly sections?: number;
}): Promise<Uint8Array>;
