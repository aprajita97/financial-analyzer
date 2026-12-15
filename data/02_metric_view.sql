-- Financial Analyzer: the governed semantic layer the app reads (Unity Catalog metric view).
--
-- The app never queries tables directly. It only asks this metric view for measures grouped by
-- dimensions (MEASURE(...) ... GROUP BY ALL), on behalf of the signed-in user, so Unity Catalog
-- permissions, row filters and column masks on the source table apply to every pivot.
--
-- Hierarchies are expressed as one dimension per level (e.g. Statement line > Account group >
-- GL account). The app groups them in client/src/pivot/fields.ts (HIERARCHIES).
--
-- Run in the same catalog/schema as 01_demo_data.sql (USE CATALOG ...; USE SCHEMA ...;).
CREATE OR REPLACE VIEW gl_actuals_metrics
WITH METRICS
LANGUAGE YAML
COMMENT 'Financial Analyzer semantic model: GL actuals with account, entity, cost centre and time hierarchies'
AS $$
version: 1.1
source: fact_gl_actuals
dimensions:
  # Time hierarchy
  - name: Fiscal Year
    expr: CAST(fiscal_year AS STRING)
  - name: Quarter
    expr: fiscal_quarter
  - name: Period
    expr: period
  # Entity hierarchy
  - name: Region
    expr: region
  - name: Country
    expr: country
  - name: Legal Entity
    expr: legal_entity
  # Account hierarchy
  - name: Statement Line
    expr: statement_line
  - name: Account Group
    expr: account_group
  - name: GL Account
    expr: gl_account_name
  # Cost centre hierarchy
  - name: Business Line
    expr: business_line
  - name: Cost Centre
    expr: cost_centre
  # Flat attribute
  - name: Local Currency
    expr: local_currency
measures:
  - name: Amount EUR
    expr: SUM(amount_eur)
  - name: Revenue EUR
    expr: SUM(amount_eur) FILTER (WHERE statement_line = '1 Revenue')
  - name: Costs EUR
    expr: SUM(amount_eur) FILTER (WHERE statement_line <> '1 Revenue')
  - name: Margin %
    expr: try_divide(SUM(amount_eur), SUM(amount_eur) FILTER (WHERE statement_line = '1 Revenue'))
  - name: Amount Local Currency
    expr: SUM(amount_lc)
  - name: Journal Lines
    expr: COUNT(1)
$$;
