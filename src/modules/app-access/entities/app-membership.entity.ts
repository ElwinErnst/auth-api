import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { ClientApp } from '../../integrations/entities/client-app.entity';
import { User } from '../../users/entities/user.entity';

/**
 * Per-user access to a single ClientApp within a tenant.
 *
 * This is the directory source of truth for *access only* ("can this person
 * enter this app?"). It intentionally carries NO role or permission: default is
 * deny (no row = no access), and fine-grained authorization stays inside each
 * app. The coarse tenant role lives in TenantMembership, not here.
 */
@Entity('app_memberships')
@Unique('uq_app_membership_app_user', ['clientAppId', 'userId'])
export class AppMembership {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'client_app_id' })
  clientAppId!: string;

  @Index()
  @Column({ name: 'user_id' })
  userId!: string;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @Column({ name: 'granted_by_user_id', type: 'uuid', nullable: true })
  grantedByUserId!: string | null;

  @ManyToOne(() => ClientApp, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'client_app_id' })
  clientApp!: ClientApp;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
