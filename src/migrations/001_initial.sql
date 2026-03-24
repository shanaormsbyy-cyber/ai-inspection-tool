-- Migration: 001_initial.sql
-- AI Property Inspection Tool - Initial Schema
-- Created: 2026-03-25

-- Enable pgcrypto for gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================
-- properties table
-- Represents a rental property (e.g., a complex or building)
-- ============================================================
CREATE TABLE IF NOT EXISTS properties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  address TEXT,
  slack_channel TEXT DEFAULT '#inspection-alerts',
  global_standards_json JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_properties_name ON properties(name);

-- ============================================================
-- units table
-- Individual rental units within a property
-- ============================================================
CREATE TABLE IF NOT EXISTS units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID REFERENCES properties(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  breezeway_unit_id TEXT,
  room_config_json JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_units_property_id ON units(property_id);
CREATE INDEX IF NOT EXISTS idx_units_breezeway_unit_id ON units(breezeway_unit_id);

-- ============================================================
-- checklist_standards table
-- AI evaluation standards per task/checklist item per unit
-- ============================================================
CREATE TABLE IF NOT EXISTS checklist_standards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id UUID REFERENCES units(id) ON DELETE CASCADE,
  task_name TEXT NOT NULL,
  required_description TEXT,
  towel_count INTEGER DEFAULT 0,
  severity TEXT DEFAULT 'WARNING' CHECK (severity IN ('CRITICAL','WARNING','INFO')),
  reference_image_urls JSONB DEFAULT '[]',
  active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_checklist_standards_unit_id ON checklist_standards(unit_id);
CREATE INDEX IF NOT EXISTS idx_checklist_standards_task_name ON checklist_standards(task_name);
CREATE INDEX IF NOT EXISTS idx_checklist_standards_active ON checklist_standards(active);

-- ============================================================
-- inspections table
-- Represents a single Breezeway checklist submission
-- ============================================================
CREATE TABLE IF NOT EXISTS inspections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id UUID REFERENCES units(id),
  breezeway_checklist_id TEXT UNIQUE,
  breezeway_property_id TEXT,
  breezeway_unit_id TEXT,
  cleaner_name TEXT,
  submitted_at TIMESTAMPTZ,
  overall_score NUMERIC(5,2),
  pass_fail TEXT DEFAULT 'PENDING' CHECK (pass_fail IN ('PASS','FAIL','PENDING')),
  total_photos INTEGER DEFAULT 0,
  processed_photos INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_inspections_unit_id ON inspections(unit_id);
CREATE INDEX IF NOT EXISTS idx_inspections_breezeway_checklist_id ON inspections(breezeway_checklist_id);
CREATE INDEX IF NOT EXISTS idx_inspections_pass_fail ON inspections(pass_fail);
CREATE INDEX IF NOT EXISTS idx_inspections_submitted_at ON inspections(submitted_at);
CREATE INDEX IF NOT EXISTS idx_inspections_cleaner_name ON inspections(cleaner_name);

-- ============================================================
-- inspection_photos table
-- Individual photos submitted as part of an inspection
-- ============================================================
CREATE TABLE IF NOT EXISTS inspection_photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id UUID REFERENCES inspections(id) ON DELETE CASCADE,
  task_name TEXT,
  photo_url TEXT,
  local_path TEXT,
  ai_score NUMERIC(5,2),
  issues_json JSONB DEFAULT '[]',
  ai_raw_response TEXT,
  towel_count_detected INTEGER,
  pass_fail TEXT CHECK (pass_fail IN ('PASS','FAIL','PENDING')),
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_inspection_photos_inspection_id ON inspection_photos(inspection_id);
CREATE INDEX IF NOT EXISTS idx_inspection_photos_task_name ON inspection_photos(task_name);
CREATE INDEX IF NOT EXISTS idx_inspection_photos_ai_score ON inspection_photos(ai_score);
CREATE INDEX IF NOT EXISTS idx_inspection_photos_pass_fail ON inspection_photos(pass_fail);

-- ============================================================
-- alerts table
-- Slack alerts sent for failed inspections
-- ============================================================
CREATE TABLE IF NOT EXISTS alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_photo_id UUID REFERENCES inspection_photos(id),
  inspection_id UUID REFERENCES inspections(id),
  slack_message_ts TEXT,
  slack_channel TEXT,
  severity TEXT CHECK (severity IN ('CRITICAL','WARNING','INFO')),
  escalated BOOLEAN DEFAULT FALSE,
  escalated_at TIMESTAMPTZ,
  escalated_by TEXT,
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_alerts_inspection_photo_id ON alerts(inspection_photo_id);
CREATE INDEX IF NOT EXISTS idx_alerts_inspection_id ON alerts(inspection_id);
CREATE INDEX IF NOT EXISTS idx_alerts_resolved_at ON alerts(resolved_at);
CREATE INDEX IF NOT EXISTS idx_alerts_severity ON alerts(severity);

-- ============================================================
-- Trigger function to update updated_at columns
-- ============================================================
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Apply updated_at trigger to all relevant tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['properties', 'units', 'checklist_standards', 'inspections']
  LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS trg_update_%s_updated_at ON %s; '
      'CREATE TRIGGER trg_update_%s_updated_at BEFORE UPDATE ON %s '
      'FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();',
      t, t, t, t
    );
  END LOOP;
END;
$$;

-- ============================================================
-- Seed: default property and unit for testing
-- (only if no properties exist yet)
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM properties LIMIT 1) THEN
    INSERT INTO properties (name, address, slack_channel, global_standards_json)
    VALUES (
      'Demo Property',
      '123 Main Street, Your City, ST 00000',
      '#inspection-alerts',
      '{
        "noPersonalBelongings": true,
        "allLightsOff": true,
        "toiletLidDown": true,
        "trashRemoved": true,
        "noClutter": true,
        "checkForDamage": true
      }'::jsonb
    );
  END IF;
END;
$$;
