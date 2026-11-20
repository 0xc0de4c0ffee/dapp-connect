/** `ipld_get` capability methods. */
export const IPLD_METHODS = ['ipld_get'] as const;
export type IpldMethod = (typeof IPLD_METHODS)[number];
