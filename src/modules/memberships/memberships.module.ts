import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TenantsModule } from '../tenants/tenants.module';
import { UsersModule } from '../users/users.module';
import { TenantMembership } from './entities/tenant-membership.entity';
import { MembershipsController } from './memberships.controller';
import { MembershipsService } from './memberships.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([TenantMembership]),
    forwardRef(() => UsersModule),
    // Was a plain (non-forwardRef) reference. TenantsModule already wraps its
    // own import of MembershipsModule in forwardRef, but Node's circular
    // require only tolerates a one-sided forwardRef as long as the other
    // module happens to finish loading first. Introducing the
    // AuthModule -> AppAccessModule -> IntegrationsModule -> AuthModule cycle
    // (per-app login access enforcement) changed module load order enough to
    // flip that, so TenantsModule was captured as `undefined` here. Making
    // both sides forwardRef is the correct, order-independent fix.
    forwardRef(() => TenantsModule),
  ],
  controllers: [MembershipsController],
  providers: [MembershipsService],
  exports: [MembershipsService],
})
export class MembershipsModule {}
