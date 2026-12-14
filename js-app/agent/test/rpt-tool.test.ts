import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { RptClient } from '@sap-ai-sdk/rpt';
import { runQuery } from '../src/db.ts';
import { closeSessionDatabase, sessionContext } from '../src/session-db.ts';
import { runRptPredictionTool } from '../src/tools/rpt-tool.ts';

for (const taskType of ['regression', 'classification'] as const) {
  test(`RPT ${taskType} writes bound predictions and nullable confidence values`, async (t) => {
    const predicted =
      taskType === 'regression' ? 12.34 : "Robert'); DROP TABLE Students;--";
    const predict = t.mock.method(
      RptClient.prototype,
      'predictParquet',
      async () => ({
        predictions: [
          {
            __row_id: 2,
            actualAmount: [
              {
                prediction: predicted,
                confidence: 0.8,
                confidence_interval: [10, 15],
              },
            ],
          },
          { __row_id: 3, actualAmount: taskType === 'regression' ? 0 : 'low' },
        ],
      }),
    );
    const sessionId = randomUUID();
    try {
      await sessionContext.run(sessionId, async () => {
        await runQuery('CREATE TABLE Students AS SELECT 1 AS id');
        await runQuery(`CREATE TABLE rpt_data AS
          SELECT * FROM (VALUES ('001', 10), ('002', NULL), ('003', NULL)) AS rows(fiscalPeriod, actualAmount)`);
        const result = await runRptPredictionTool.invoke({
          tableName: 'rpt_data',
          outputTable: 'rpt_predictions',
          predictionWhere: 'actualAmount IS NULL',
          targetColumn: 'actualAmount',
          taskType,
        });
        assert.match(String(result), /Wrote 2 predicted rows/);
        assert.equal(predict.mock.callCount(), 1);
        assert.deepEqual(await runQuery('SELECT * FROM Students'), [{ id: 1 }]);
        assert.deepEqual(
          await runQuery('SELECT * FROM rpt_predictions ORDER BY fiscalPeriod'),
          [
            {
              fiscalPeriod: '002',
              predicted_actualAmount: predicted,
              confidence_actualAmount: 0.8,
              confidence_interval_lower_actualAmount: 10,
              confidence_interval_upper_actualAmount: 15,
            },
            {
              fiscalPeriod: '003',
              predicted_actualAmount: taskType === 'regression' ? 0 : 'low',
              confidence_actualAmount: null,
              confidence_interval_lower_actualAmount: null,
              confidence_interval_upper_actualAmount: null,
            },
          ],
        );
        assert.deepEqual(
          await runQuery('SELECT COUNT(*) AS count FROM rpt_data'),
          [{ count: 3n }],
        );
      });
    } finally {
      await closeSessionDatabase(sessionId);
    }
  });
}
