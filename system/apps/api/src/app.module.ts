import { Controller, Get, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthGuard, Public } from './common/auth';
import { CommonModule } from './common/common.module';
import { DbService } from './common/db.service';
import { AllExceptionsFilter } from './common/http';
import { MlClient } from './common/ml.client';
import { AdminController } from './modules/admin/admin.controller';
import { AiController } from './modules/ai/ai.controller';
import { AiService } from './modules/ai/ai.service';
import { AssistantController } from './modules/ai/assistant.controller';
import { AnchorService, AuditController } from './modules/audit/audit.controller';
import { AuthController } from './modules/auth/auth.controller';
import { BankController } from './modules/bank/bank.controller';
import { DbExplorerController } from './modules/dbexplorer/dbexplorer.controller';
import { ExpensesController } from './modules/expenses/expenses.controller';
import { GlController } from './modules/gl/gl.controller';
import { BillsController, ContactsController, DocumentsController, InvoicesController } from './modules/invoices/invoices.controller';
import { InvoicesService } from './modules/invoices/invoices.service';
import { PlanningController } from './modules/planning/planning.controller';
import { DashboardController, ReportsController } from './modules/reports/reports.controller';
import { TaxController } from './modules/tax/tax.controller';

@Controller('health')
class HealthController {
  constructor(private readonly db: DbService, private readonly ml: MlClient) {}
  @Public() @Get()
  async health() {
    const db = await this.db.raw((q) => q.one('SELECT 1 AS ok')).then(() => 'ok').catch((e) => `down: ${e.message}`);
    return { status: db === 'ok' ? 'ok' : 'degraded', database: db, ml: (await this.ml.health()) ? 'ok' : 'unavailable', time: new Date().toISOString() };
  }
}

/* Module boundaries mirror thesis Table 5.2. The AI module is shared by the sub-ledgers. */
@Module({ providers: [AiService], controllers: [AiController, AssistantController], exports: [AiService] })
class AiModule {}

@Module({ imports: [AiModule], providers: [InvoicesService], controllers: [BillsController, InvoicesController, ContactsController, DocumentsController] })
class SubledgerModule {}

@Module({ controllers: [AuthController, AdminController] })
class IdentityModule {}

@Module({ controllers: [GlController] })
class LedgerModule {}

@Module({ imports: [AiModule], controllers: [BankController] })
class BankingModule {}

@Module({ imports: [AiModule], controllers: [ExpensesController] })
class ExpenseModule {}

@Module({ imports: [AiModule], controllers: [PlanningController] })
class PlanningModule {}

@Module({ controllers: [TaxController] })
class TaxModule {}

@Module({ controllers: [ReportsController, DashboardController] })
class ReportingModule {}

@Module({ providers: [AnchorService], controllers: [AuditController, DbExplorerController] })
class AuditModule {}

@Module({
  imports: [CommonModule, IdentityModule, LedgerModule, SubledgerModule, BankingModule, ExpenseModule, PlanningModule, TaxModule, ReportingModule, AuditModule, AiModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
