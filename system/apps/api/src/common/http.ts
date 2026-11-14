import {
  ArgumentsHost, BadRequestException, Catch, ExceptionFilter, HttpException, Logger, PipeTransform,
} from '@nestjs/common';
import type { Response } from 'express';
import { ZodError, ZodType } from 'zod';

/** Validates request bodies / queries with zod. */
export class ZodPipe<T> implements PipeTransform {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    const r = this.schema.safeParse(value ?? {});
    if (!r.success) {
      throw new BadRequestException({
        message: 'Validation failed: ' + r.error.issues.map((i) => `${i.path.join('.') || 'body'} – ${i.message}`).join('; '),
        issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        code: 'VALIDATION',
      });
    }
    return r.data;
  }
}

const PG_STATUS: Record<string, [number, string]> = {
  FM403: [403, 'TENANT_CONTEXT'], FM404: [404, 'NOT_FOUND'], FM409: [409, 'LEDGER_RULE'], FM422: [422, 'LEDGER_INVARIANT'],
  '23505': [409, 'DUPLICATE'], '23503': [409, 'REFERENCE'], '23514': [422, 'CONSTRAINT'], '23P01': [409, 'OVERLAP'],
  '42501': [403, 'DB_PRIVILEGE'], '22P02': [400, 'INVALID_INPUT'], '22003': [400, 'OUT_OF_RANGE'], '57014': [408, 'TIMEOUT'],
};

/**
 * Maps database rule violations to HTTP responses so users see *why* the ledger refused something
 * (e.g. "Period 2026-07 is soft-closed", "Entry is unbalanced").
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Http');

  catch(err: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (err instanceof HttpException) {
      const body = err.getResponse();
      const payload = typeof body === 'string' ? { message: body } : body;
      return res.status(err.getStatus()).json({ statusCode: err.getStatus(), ...(payload as object) });
    }
    if (err instanceof ZodError) {
      return res.status(400).json({ statusCode: 400, message: err.issues.map((i) => i.message).join('; '), code: 'VALIDATION' });
    }
    const mapped = err?.code && PG_STATUS[err.code];
    if (mapped) {
      const [status, code] = mapped;
      let message: string = err.message;
      if (err.code === '23505') message = `Duplicate value${err.detail ? ': ' + err.detail.replace(/^Key /, '') : ''}`;
      if (err.code === '23503') message = `The referenced record does not exist or is still in use${err.table ? ` (${err.table})` : ''}`;
      if (err.code === '23514') message = `Rejected by database constraint ${err.constraint ?? ''}`.trim();
      if (err.code === '42501') message = `The database refused this operation (${err.message})`;
      return res.status(status).json({ statusCode: status, message, code, source: 'database' });
    }
    if (err?.type === 'entity.too.large') return res.status(413).json({ statusCode: 413, message: 'Request too large' });
    this.log.error(err?.stack ?? String(err));
    return res.status(500).json({ statusCode: 500, message: 'Internal server error' });
  }
}
