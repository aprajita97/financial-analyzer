-- Financial Analyzer: point the app at YOUR actuals (template).
--
-- 1. Pick (or build) one table or view at the grain you want to analyse, e.g. GL actuals per
--    month x company code x GL account x cost centre, with the hierarchy levels as columns.
--    With SAP Business Data Cloud the finance data products arrive in Unity Catalog as Delta
--    shares / tables; a simple view on top that joins the master-data texts is usually enough.
-- 2. Create a metric view on it like the one below (one dimension per hierarchy level).
-- 3. In the app, set the metric view in config/metric-views/definitions.json and the field list
--    (groups, hierarchies, measure formats) in client/src/pivot/fields.ts, then run
--    `npm run typegen` (see README.md, "Use your own data").
--
-- Keep the dimension/measure NAMES stable once users have saved views: saved layouts refer to them.

CREATE OR REPLACE VIEW <catalog>.<schema>.<your_metrics_view>
WITH METRICS
LANGUAGE YAML
COMMENT 'Financial Analyzer semantic model over <source>'
AS $$
version: 1.1
source: <catalog>.<schema>.<your_actuals_table_or_view>
# Optional: filter that always applies, e.g. only posted documents of the actual ledger
# filter: ledger = '0L' AND posting_status = 'POSTED'
dimensions:
  - name: Fiscal Year
    expr: CAST(<fiscal_year_column> AS STRING)
  - name: Period
    expr: <fiscal_period_column>            # e.g. 'yyyy-MM' or '001'..'012'
  - name: Company Code
    expr: <company_code_text_column>
  - name: Statement Line                    # level 1 of the account hierarchy
    expr: <hierarchy_level_1_column>
  - name: Account Group                     # level 2
    expr: <hierarchy_level_2_column>
  - name: GL Account                        # leaf
    expr: concat(<gl_account_column>, ' ', <gl_account_text_column>)
  - name: Cost Centre
    expr: <cost_centre_text_column>
measures:
  - name: Amount EUR
    expr: SUM(<amount_in_group_currency_column>)
  - name: Journal Lines
    expr: COUNT(1)
$$;

-- The app reads the metric view on behalf of each user, so every user needs:
--   GRANT USE CATALOG ON CATALOG <catalog> TO `<group>`;
--   GRANT USE SCHEMA, SELECT ON SCHEMA <catalog>.<schema> TO `<group>`;
-- and the app's service principal needs the same once, for type generation at build time.
