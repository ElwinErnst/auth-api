import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/**
 * A single-use authorization code. Only the SHA-256 of the code is stored;
 * the plaintext exists solely in the redirect to the client.
 */
@Entity('oauth_authorization_codes')
export class OAuthAuthorizationCode {
  @PrimaryColumn({ type: 'varchar', length: 64, name: 'code_hash' })
  codeHash!: string;

  @Index('IDX_oauth_authorization_codes_client_id')
  @Column({ type: 'varchar', length: 64, name: 'client_id' })
  clientId!: string;

  @Column({ type: 'uuid', name: 'user_id' })
  userId!: string;

  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @Column({ type: 'varchar', length: 20 })
  role!: string;

  @Column({ type: 'text', name: 'redirect_uri' })
  redirectUri!: string;

  @Column({ type: 'varchar', length: 128, name: 'code_challenge' })
  codeChallenge!: string;

  @Column({ type: 'varchar', length: 10, name: 'code_challenge_method' })
  codeChallengeMethod!: string;

  @Column({ type: 'text', nullable: true })
  scope!: string | null;

  /** RFC 8707 resource indicator, normalized. */
  @Column({ type: 'text', nullable: true })
  resource!: string | null;

  /** Audience resolved at authorization time (resource or client default). */
  @Column({ type: 'varchar', length: 200 })
  audience!: string;

  /** Session minted on redemption, revoked if the code is replayed. */
  @Column({ type: 'uuid', name: 'session_id', nullable: true })
  sessionId!: string | null;

  /** Browser context of the user who approved, used for the new session. */
  @Column({ type: 'text', nullable: true })
  ip!: string | null;

  @Column({ type: 'text', name: 'user_agent', nullable: true })
  userAgent!: string | null;

  @Index('IDX_oauth_authorization_codes_expires_at')
  @Column({ type: 'timestamptz', name: 'expires_at' })
  expiresAt!: Date;

  @Column({ type: 'timestamptz', name: 'consumed_at', nullable: true })
  consumedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
