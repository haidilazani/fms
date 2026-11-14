/** Builds parameterised WHERE clauses: add('col = ?', v) — every "?" in a fragment refers to the same value. */
export class Filters {
  readonly where: string[] = [];
  readonly params: unknown[] = [];

  add(fragment: string, value: unknown) {
    if (value === undefined || value === null || value === '') return this;
    this.params.push(value);
    this.where.push(fragment.replaceAll('?', `$${this.params.length}`));
    return this;
  }

  raw(fragment: string) {
    this.where.push(fragment);
    return this;
  }

  get sql() {
    return this.where.length ? `WHERE ${this.where.join(' AND ')}` : '';
  }

  /** Appends LIMIT/OFFSET parameters and returns the SQL suffix. */
  page(page: number, pageSize: number) {
    this.params.push(pageSize, (page - 1) * pageSize);
    return `LIMIT $${this.params.length - 1} OFFSET $${this.params.length}`;
  }
}
