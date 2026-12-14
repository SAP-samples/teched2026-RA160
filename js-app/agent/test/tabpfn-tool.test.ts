import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { TabpfnClient } from '@sap-ai-sdk/tabpfn';
import { runQuery } from '../src/db.ts';
import {
  clearSession,
  createSession,
  sessionContext,
} from '../src/session-store.ts';
import { runTabpfnPredictionTool } from '../src/tools/tabpfn-tool.ts';

for (const taskType of ['regression', 'classification'] as const) {
  test(`TabPFN ${taskType} uses the published SDK payload and preserves row alignment`, async (t) => {
    const predictions =
      taskType === 'regression'
        ? [30, 40]
        : ["Robert'); DROP TABLE Students;--", "O'Brien\\\n🦆"];
    const predict = t.mock.method(
      TabpfnClient.prototype,
      'predict',
      async (request: Parameters<TabpfnClient['predict']>[0]) => {
        assert.deepEqual(Object.keys(request).sort(), [
          'X_test',
          'X_train',
          'task_config',
          'y_train',
        ]);
        assert.deepEqual(request.X_train, [
          ['001', 'A'],
          ['002', 'B'],
        ]);
        assert.deepEqual(request.y_train, [10, 20]);
        assert.deepEqual(request.X_test, [
          ['003', 'A'],
          ['004', 'B'],
        ]);
        assert.deepEqual(request.task_config, {
          task: taskType,
          predict_params: {
            output_type: taskType === 'regression' ? 'median' : 'preds',
          },
          tabpfn_config: { categorical_features_indices: [1] },
        });
        return { prediction: predictions };
      },
    );
    const sessionId = createSession();
    try {
      await sessionContext.run(sessionId, async () => {
        await runQuery('CREATE TABLE Students AS SELECT 1 AS id');
        await runQuery(`CREATE TABLE tabpfn_data AS
          SELECT * FROM (VALUES
            ('004', 'B', NULL, 400),
            ('002', 'B', 20, 200),
            ('003', 'A', NULL, 300),
            ('001', 'A', 10, 100)
          ) AS rows(fiscalPeriod, glAccount, actualAmount, amountInGlobalCurrency)`);
        const result = await runTabpfnPredictionTool.invoke({
          tableName: 'tabpfn_data',
          outputTable: 'tabpfn_predictions',
          predictionWhere: 'actualAmount IS NULL',
          targetColumn: 'actualAmount',
          taskType,
          outputType: taskType === 'regression' ? 'median' : 'preds',
          categoricalFeatureColumns: ['glAccount'],
        });
        assert.match(String(result), /Wrote 2 predicted rows/);
        assert.equal(predict.mock.callCount(), 1);
        assert.deepEqual(await runQuery('SELECT * FROM Students'), [{ id: 1 }]);
        assert.deepEqual(
          await runQuery(
            'SELECT * FROM tabpfn_predictions ORDER BY fiscalPeriod',
          ),
          [
            {
              fiscalPeriod: '003',
              glAccount: 'A',
              predicted_actualAmount: predictions[0],
            },
            {
              fiscalPeriod: '004',
              glAccount: 'B',
              predicted_actualAmount: predictions[1],
            },
          ],
        );
        assert.deepEqual(
          await runQuery(
            "SELECT table_name FROM information_schema.tables WHERE table_name LIKE '_tabpfn_input_%'",
          ),
          [],
        );
      });
    } finally {
      await clearSession(sessionId);
    }
  });
}
