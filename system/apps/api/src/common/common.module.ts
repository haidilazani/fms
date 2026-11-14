import { Global, Module } from '@nestjs/common';
import { AccessService } from './access.service';
import { AuditService } from './audit.service';
import { DbService } from './db.service';
import { LedgerService } from './ledger.service';
import { MlClient } from './ml.client';
import { OutboxDispatcher } from './outbox.dispatcher';
import { StorageService } from './storage.service';

/** Shared kernel of the modular monolith (thesis Figure 5.1): DB access, ledger posting, audit, AI client. */
@Global()
@Module({
  providers: [DbService, AccessService, AuditService, LedgerService, MlClient, OutboxDispatcher, StorageService],
  exports: [DbService, AccessService, AuditService, LedgerService, MlClient, StorageService],
})
export class CommonModule {}
