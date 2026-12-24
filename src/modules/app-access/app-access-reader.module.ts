import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AppMembership } from './entities/app-membership.entity';
import { AppAccessReaderService } from './app-access-reader.service';

/**
 * Minimal, dependency-free module exposing read-only app-access lookups for the
 * token layer. Kept separate from AppAccessModule (which pulls in Integrations
 * and would form a cycle with AuthModule).
 */
@Module({
  imports: [TypeOrmModule.forFeature([AppMembership])],
  providers: [AppAccessReaderService],
  exports: [AppAccessReaderService],
})
export class AppAccessReaderModule {}
