import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillingMeteringService } from '../../common/modules/billing-metering/billing-metering.service';
import { AuthModule } from '../auth/auth.module';
import { EntitlementsModule } from '../entitlements/entitlements.module';
import { TenantsModule } from '../tenants/tenants.module';
import { ClientApp } from './entities/client-app.entity';
import { ServiceAccount } from './entities/service-account.entity';
import { Environment } from './entities/environment.entity';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { SecretRotationCron } from './secret-rotation.cron';

@Module({
  imports: [
    TypeOrmModule.forFeature([ClientApp, ServiceAccount, Environment]),
    TenantsModule,
    EntitlementsModule,
    // Closes the AuthModule -> AppAccessModule -> IntegrationsModule ->
    // AuthModule cycle introduced by per-app login access enforcement.
    forwardRef(() => AuthModule),
  ],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, BillingMeteringService, SecretRotationCron],
  exports: [IntegrationsService],
})
export class IntegrationsModule {}
