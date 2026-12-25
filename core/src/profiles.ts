/** Named session profiles and their wire-visible behavioral differences. */
export interface SessionProfile {
  readonly name: 'dapp' | 'whisper';
  /** Admit `session_event` EIP-1193-style notifications in both directions. */
  readonly providerEvents: boolean;
}

export type ProfileName = SessionProfile['name'];

const PROFILES: Record<ProfileName, SessionProfile> = {
  dapp: { name: 'dapp', providerEvents: true },
  whisper: { name: 'whisper', providerEvents: false },
};

export function sessionProfile(name: string | undefined): SessionProfile {
  const profile = PROFILES[(name ?? 'dapp') as ProfileName];
  if (!profile) throw new Error('profile is invalid');
  return profile;
}
