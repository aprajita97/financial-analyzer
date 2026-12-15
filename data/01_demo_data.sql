-- Financial Analyzer: synthetic demo data (general-ledger ACTUALS), shaped like finance data that
-- arrives from SAP (e.g. via SAP Business Data Cloud data products) into Unity Catalog.
--
-- ALL DATA IS SYNTHETIC. Replace this file with your own source: see data/03_your_data_template.sql.
--
-- Run in a SQL editor / notebook on a SQL warehouse. Set the catalog and schema first:
--   USE CATALOG <your_catalog>;  CREATE SCHEMA IF NOT EXISTS financial_analyzer;  USE SCHEMA financial_analyzer;
-- The statements below use unqualified names, so they land in the current catalog/schema.

-- ---------------------------------------------------------------- dimensions
CREATE OR REPLACE TABLE dim_entity
COMMENT 'Legal entities with their reporting hierarchy: Region > Country > Legal entity (synthetic)'
AS SELECT * FROM VALUES
  ('LU01', 'Luxembourg S.a r.l.',  'Luxembourg',     'EMEA',     'EUR', 1.00),
  ('LU02', 'Luxembourg Fund Services S.A.', 'Luxembourg', 'EMEA', 'EUR', 0.70),
  ('IE01', 'Ireland Ltd',          'Ireland',        'EMEA',     'EUR', 0.65),
  ('NL01', 'Netherlands B.V.',     'Netherlands',    'EMEA',     'EUR', 0.45),
  ('UK01', 'UK Ltd',               'United Kingdom', 'EMEA',     'GBP', 0.80),
  ('JE01', 'Jersey Ltd',           'Jersey',         'EMEA',     'GBP', 0.40),
  ('US01', 'US LLC',               'United States',  'Americas', 'USD', 0.95),
  ('KY01', 'Cayman Ltd',           'Cayman Islands', 'Americas', 'USD', 0.35),
  ('CA01', 'Canada Inc',           'Canada',         'Americas', 'CAD', 0.30),
  ('SG01', 'Singapore Pte Ltd',    'Singapore',      'APAC',     'SGD', 0.40),
  ('HK01', 'Hong Kong Ltd',        'Hong Kong',      'APAC',     'HKD', 0.30),
  ('AU01', 'Australia Pty Ltd',    'Australia',      'APAC',     'AUD', 0.25)
AS t(entity_code, legal_entity, country, region, local_currency, size_factor);

-- Account hierarchy: Statement line (level 1) > Account group (level 2) > GL account (leaf).
-- sign: +1 revenue, -1 cost (amounts are stored with the P&L sign: revenue positive, costs negative).
CREATE OR REPLACE TABLE dim_account
COMMENT 'GL accounts with the P&L hierarchy: Statement line > Account group > GL account (synthetic)'
AS SELECT * FROM VALUES
  ('400100', '400100 Fund administration fees',     'Fee income',               '1 Revenue',                 10, 1,  1.00),
  ('400200', '400200 Depositary fees',              'Fee income',               '1 Revenue',                 10, 1,  0.35),
  ('400300', '400300 Transfer agency fees',         'Fee income',               '1 Revenue',                 10, 1,  0.30),
  ('400400', '400400 Corporate services fees',      'Fee income',               '1 Revenue',                 10, 1,  0.45),
  ('400500', '400500 Loan administration fees',     'Fee income',               '1 Revenue',                 10, 1,  0.55),
  ('410100', '410100 Pass-through income',          'Other income',             '1 Revenue',                 11, 1,  0.10),
  ('410200', '410200 Interest income',              'Other income',             '1 Revenue',                 11, 1,  0.04),
  ('500100', '500100 Salaries and wages',           'Personnel costs',          '2 Operating expenses',      20, -1, 0.95),
  ('500200', '500200 Bonuses',                      'Personnel costs',          '2 Operating expenses',      20, -1, 0.18),
  ('500300', '500300 Social security',              'Personnel costs',          '2 Operating expenses',      20, -1, 0.16),
  ('500400', '500400 Pensions',                     'Personnel costs',          '2 Operating expenses',      20, -1, 0.08),
  ('510100', '510100 Office rent',                  'Premises',                 '2 Operating expenses',      21, -1, 0.12),
  ('510200', '510200 Utilities and service charges','Premises',                 '2 Operating expenses',      21, -1, 0.03),
  ('520100', '520100 Software licences',            'Technology',               '2 Operating expenses',      22, -1, 0.10),
  ('520200', '520200 Cloud and data platform',      'Technology',               '2 Operating expenses',      22, -1, 0.07),
  ('520300', '520300 IT contractors',               'Technology',               '2 Operating expenses',      22, -1, 0.06),
  ('530100', '530100 Travel',                       'General and administrative','2 Operating expenses',     23, -1, 0.03),
  ('530200', '530200 Legal and professional fees',  'General and administrative','2 Operating expenses',     23, -1, 0.05),
  ('530300', '530300 Insurance',                    'General and administrative','2 Operating expenses',     23, -1, 0.02),
  ('530400', '530400 Marketing',                    'General and administrative','2 Operating expenses',     23, -1, 0.02),
  ('600100', '600100 Depreciation',                 'Depreciation and amortisation','3 Non-operating items', 30, -1, 0.04),
  ('600200', '600200 Amortisation of intangibles',  'Depreciation and amortisation','3 Non-operating items', 30, -1, 0.03),
  ('610100', '610100 Interest expense',             'Finance costs',            '3 Non-operating items',     31, -1, 0.03),
  ('610200', '610200 FX result',                    'Finance costs',            '3 Non-operating items',     31, -1, 0.01),
  ('700100', '700100 Income tax',                   'Taxes',                    '4 Taxes',                   40, -1, 0.06)
AS t(gl_account, gl_account_name, account_group, statement_line, group_sort, sign, weight);

-- Cost centre hierarchy: Business line > Department (cost centre).
CREATE OR REPLACE TABLE dim_cost_centre
COMMENT 'Cost centres with their hierarchy: Business line > Cost centre (synthetic)'
AS SELECT * FROM VALUES
  ('CC110', 'Fund accounting',        'Fund Services',        0.30),
  ('CC120', 'Investor services',      'Fund Services',        0.20),
  ('CC130', 'Depositary',             'Fund Services',        0.12),
  ('CC210', 'Corporate secretarial',  'Corporate Services',   0.12),
  ('CC220', 'Domiciliation',          'Corporate Services',   0.06),
  ('CC310', 'Loan agency',            'Debt Capital Markets', 0.10),
  ('CC320', 'Trustee services',       'Debt Capital Markets', 0.05),
  ('CC910', 'Finance',                'Group functions',      0.02),
  ('CC920', 'Technology',             'Group functions',      0.02),
  ('CC930', 'HR',                     'Group functions',      0.01)
AS t(cost_centre_code, cost_centre, business_line, weight);

-- ---------------------------------------------------------------- fact: GL actuals per month
-- Grain: period x legal entity x GL account x cost centre. Amounts in EUR (group currency) and in the
-- entity's local currency. Revenue accounts are only booked on client-facing cost centres; group
-- functions carry costs only.
CREATE OR REPLACE TABLE fact_gl_actuals
COMMENT 'Monthly general-ledger ACTUALS by legal entity, GL account and cost centre (synthetic)'
AS
WITH months AS (
  SELECT explode(sequence(DATE'2025-01-01', DATE'2026-11-01', INTERVAL 1 MONTH)) AS period_month
),
fx AS (
  SELECT * FROM VALUES ('EUR', 1.0), ('GBP', 0.85), ('USD', 1.08), ('CAD', 1.47), ('SGD', 1.45), ('HKD', 8.45), ('AUD', 1.64)
  AS t(currency, per_eur)
),
grid AS (
  SELECT m.period_month, e.*, a.gl_account, a.gl_account_name, a.account_group, a.statement_line, a.group_sort,
         a.sign, a.weight AS account_weight, c.cost_centre_code, c.cost_centre, c.business_line, c.weight AS cc_weight,
         months_between(m.period_month, DATE'2025-01-01') AS m_idx,
         pmod(abs(hash(e.entity_code, a.gl_account, c.cost_centre_code, m.period_month)), 1000) / 1000.0 AS noise
  FROM months m
  CROSS JOIN dim_entity e
  CROSS JOIN dim_account a
  CROSS JOIN dim_cost_centre c
  WHERE NOT (a.sign = 1 AND c.business_line = 'Group functions')
    -- not every entity runs every cost centre
    AND pmod(abs(hash(e.entity_code, c.cost_centre_code)), 10) < 7
)
SELECT
  g.period_month,
  date_format(g.period_month, 'yyyy-MM')         AS period,
  year(g.period_month)                           AS fiscal_year,
  concat('Q', quarter(g.period_month))           AS fiscal_quarter,
  g.region, g.country, g.entity_code, g.legal_entity, g.local_currency,
  g.statement_line, g.account_group, g.group_sort, g.gl_account, g.gl_account_name,
  g.business_line, g.cost_centre_code, g.cost_centre,
  round(
    g.sign * 420000 * g.size_factor * g.account_weight * g.cc_weight
      * (1 + 0.009 * g.m_idx)                                          -- growth
      * (0.82 + 0.36 * g.noise)                                        -- noise
      * CASE WHEN g.sign = 1 AND month(g.period_month) IN (3, 6, 9, 12) THEN 1.15 ELSE 1 END
      * CASE WHEN g.gl_account = '500200' AND month(g.period_month) <> 3 THEN 0.15 ELSE 1 END, -- bonus in March
    2) AS amount_eur,
  f.per_eur AS fx_rate_per_eur
FROM grid g
JOIN fx f ON f.currency = g.local_currency;

ALTER TABLE fact_gl_actuals ADD COLUMN amount_lc DECIMAL(18, 2) COMMENT 'Amount in the entity local currency';
UPDATE fact_gl_actuals SET amount_lc = round(amount_eur * fx_rate_per_eur, 2);
