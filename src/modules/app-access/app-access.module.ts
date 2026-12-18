import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IntegrationsModule } from '../integrations/integrations.module';
import { MembershipsModule } from '../memberships/memberships.module';
import { AppMembership } from './entities/app-membership.entity';
import { AppAccessController } from './app-access.controller';
import { AppAccessService } from './app-access.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([AppMembership]),
    IntegrationsModule,
    MembershipsModule,
  ],
  controllers: [AppAccessController],
  providers: [AppAccessService],
  exports: [AppAccessService],
})
export class AppAccessModule {}
