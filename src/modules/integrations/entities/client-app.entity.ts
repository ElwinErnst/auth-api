import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  JoinColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { ServiceAccount } from './service-account.entity';

@Entity('client_apps')
@Index('UQ_client_apps_tenant_slug', ['tenantId', 'slug'], { unique: true })
@Index('UQ_client_apps_audience', ['audience'], {
  unique: true,
  where: '"audience" IS NOT NULL',
})
export class ClientApp {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant!: Tenant;

  @Column()
  name!: string;

  @Column()
  slug!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /**
   * Access-token audience stamped on first-party logins that target this app
   * (passed as `clientAppId` at login). Null = use the shared first-party
   * default audience, so apps without a dedicated audience are unaffected.
   */
  @Column({ type: 'varchar', length: 255, nullable: true })
  audience!: string | null;

  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @OneToMany(() => ServiceAccount, (account) => account.clientApp)
  serviceAccounts!: ServiceAccount[];

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
