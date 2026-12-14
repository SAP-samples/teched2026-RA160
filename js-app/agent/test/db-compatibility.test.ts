import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runQuery } from '../src/db.ts';
import { withParquetBlob } from '../src/parquet.ts';
import { closeSessionDatabase, sessionContext } from '../src/session-db.ts';
import { runSqlTool } from '../src/tools/sql-tool.ts';

test('DuckDB binds Bobby Tables and special characters as values, not SQL', async () => {
  const sessionId = randomUUID();
  const values = ["Robert'); DROP TABLE Students;--", "O'Brien\n\\🦆"];
  try {
    await sessionContext.run(sessionId, async () => {
      await runQuery(
        'CREATE TABLE Students (id INTEGER); INSERT INTO Students VALUES (1)',
      );
      for (const value of values) {
        await runQuery(
          'CREATE OR REPLACE TABLE bound_values AS SELECT ?::VARCHAR AS label, ?::DOUBLE AS amount',
          [value, null],
        );
        assert.deepEqual(await runQuery('SELECT * FROM bound_values'), [
          { label: value, amount: null },
        ]);
        assert.deepEqual(await runQuery('SELECT * FROM Students'), [{ id: 1 }]);
      }
    });
  } finally {
    await closeSessionDatabase(sessionId);
  }
});

test('DuckDB preserves column casing and normalizes decimal aggregates for SQL output', async () => {
  const sessionId = randomUUID();
  try {
    await sessionContext.run(sessionId, async () => {
      await runQuery(`CREATE TABLE amounts AS
        SELECT * FROM (VALUES ('001', 12.34::DECIMAL(18,2)), ('001', -2.34::DECIMAL(18,2)))
        AS rows(fiscalPeriod, actualAmount)`);
      const sql =
        'SELECT fiscalPeriod, SUM(actualAmount) AS totalAmount, COUNT(*) AS rowCount FROM amounts GROUP BY fiscalPeriod';
      assert.deepEqual(await runQuery(sql), [
        { fiscalPeriod: '001', totalAmount: 10, rowCount: 2n },
      ]);
      assert.deepEqual(JSON.parse(String(await runSqlTool.invoke({ sql }))), [
        { fiscalPeriod: '001', totalAmount: 10, rowCount: 2 },
      ]);
    });
  } finally {
    await closeSessionDatabase(sessionId);
  }
});

test('DuckDB exports prediction input as valid Parquet', async () => {
  const sessionId = randomUUID();
  try {
    await sessionContext.run(sessionId, async () => {
      await runQuery(`CREATE TABLE rpt_input AS SELECT '2026' AS ledgerFiscalYear,
        '003' AS fiscalPeriod, 12.34::DECIMAL(18,2) AS actualAmount, 1 AS __row_id`);
      await withParquetBlob(
        'rpt_input',
        ['ledgerFiscalYear', 'fiscalPeriod', 'actualAmount'],
        async (blob) => {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), 'PAR1');
          assert.equal(new TextDecoder().decode(bytes.slice(-4)), 'PAR1');
          const [metadata] = await runQuery('DESCRIBE SELECT * FROM rpt_input');
          assert.equal(metadata.column_name, 'ledgerFiscalYear');
        },
      );
    });
  } finally {
    await closeSessionDatabase(sessionId);
  }
});
