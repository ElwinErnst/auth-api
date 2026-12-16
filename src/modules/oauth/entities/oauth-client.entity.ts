import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';

/**
 * An OAuth 2.1 client (RFC 7591 dynamic registration). Only public clients
 * (`token_endpoint_auth_method = 'none'`, PKCE mandatory) are supported.
 */
@Entity('oauth_clients')
export class OAuthClient {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('UQ_oauth_clients_client_id', { unique: true })
  @Column({ type: 'varchar', length: 64, name: 'client_id' })
  clientId!: string;

  @Column({ type: 'varchar', length: 200, name: 'client_name', nullable: true })
  clientName!: string | null;

  @Column({ type: 'text', array: true, name: 'redirect_uris' })
  redirectUris!: string[];

  @Column({ type: 'text', array: true, name: 'grant_types' })
  grantTypes!: string[];

  @Column({
    type: 'varchar',
    length: 32,
    name: 'token_endpoint_auth_method',
    default: 'none',
  })
  tokenEndpointAuthMethod!: string;

  /** When set, users can only authorize this client within this tenant. */
  @Column({ type: 'uuid', name: 'tenant_id', nullable: true })
  tenantId!: string | null;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'tenant_id' })
  tenant!: Tenant | null;

  /** Audience used when the authorization request carries no `resource`. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  audience!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
