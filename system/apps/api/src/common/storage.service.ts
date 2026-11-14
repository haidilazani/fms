import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { sha256 } from './crypto';

const ALLOWED = new Map([
  ['application/pdf', '.pdf'], ['image/png', '.png'], ['image/jpeg', '.jpg'], ['text/plain', '.txt'], ['text/csv', '.csv'],
  ['application/xml', '.xml'], ['text/xml', '.xml'], ['application/x-ofx', '.ofx'], ['application/octet-stream', '.bin'],
]);

/** Content-addressed document store (stand-in for S3/MinIO): <storage>/<org>/<sha256>.<ext>. */
@Injectable()
export class StorageService {
  save(orgId: number, file: { buffer: Buffer; mimetype: string; originalname: string }) {
    if (!ALLOWED.has(file.mimetype)) throw new BadRequestException(`File type ${file.mimetype} is not allowed`);
    const digest = sha256(file.buffer);
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z.]/g, '') || ALLOWED.get(file.mimetype)!;
    const rel = path.join(String(orgId), `${digest}${ext}`);
    const abs = path.join(config.storageDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (!fs.existsSync(abs)) fs.writeFileSync(abs, file.buffer, { mode: 0o600 });
    return { uri: `storage/${rel}`, sha256: digest, size: file.buffer.length };
  }

  read(uri: string): Buffer {
    const rel = uri.replace(/^storage\//, '');
    const abs = path.resolve(config.storageDir, rel);
    if (!abs.startsWith(path.resolve(config.storageDir) + path.sep) || !fs.existsSync(abs)) throw new NotFoundException('File not found');
    return fs.readFileSync(abs);
  }
}
