-- ============================================================================
-- SmartTower IoT — Esquema 100% Supabase (PostgreSQL)
-- Ejecuta este script una vez en: Supabase Dashboard -> SQL Editor -> New Query
-- ============================================================================

-- 1. Tabla de Usuarios (Relación estricta 1 a 1: Usuario <-> Llave RFID exclusiva)
CREATE TABLE IF NOT EXISTS public.users (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  pin TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'resident')),
  department TEXT NULL CHECK (department IN ('dpto1', 'dpto2', 'dpto3')),
  rfid_uid TEXT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_role_dept_check CHECK (
    (role = 'admin' AND department IS NULL) OR
    (role = 'resident' AND department IS NOT NULL)
  )
);

-- Unicidad insensible a mayúsculas/minúsculas en username
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower
  ON public.users (LOWER(username));

-- Índice único parcial: cada rfid_uid asignado pertenece a un único usuario
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_rfid_uid_unique
  ON public.users (rfid_uid)
  WHERE rfid_uid IS NOT NULL;

-- 2. Tabla de Dispositivos ESP32 Aprobados (reemplaza devices.json)
CREATE TABLE IF NOT EXISTS public.approved_devices (
  device_id TEXT PRIMARY KEY,
  device_name TEXT NOT NULL,
  approved_by TEXT NOT NULL DEFAULT 'App',
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Tabla de Historial de Accesos y Eventos de Seguridad
CREATE TABLE IF NOT EXISTS public.access_logs (
  id BIGSERIAL PRIMARY KEY,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'success', 'warning', 'danger')),
  message TEXT NOT NULL,
  event_type TEXT NULL,
  uid TEXT NULL,
  user_id BIGINT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  department TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_access_logs_created_at
  ON public.access_logs (created_at DESC);

-- Seguridad RLS: el backend usa SUPABASE_SERVICE_ROLE_KEY (acceso total en servidor)
-- y bloquea lecturas/escrituras directas desde clientes anónimos
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approved_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.access_logs ENABLE ROW LEVEL SECURITY;

-- Seed inicial idempotente (deja libre "5E A2 FC 06" para altas en vivo)
INSERT INTO public.users (name, username, pin, role, department, rfid_uid, active)
VALUES
  ('Administrador', 'admin', '0000', 'admin', NULL, NULL, TRUE),
  ('Carlos Ruiz', 'dpto1', '1111', 'resident', 'dpto1', '60 19 5D 1B', TRUE),
  ('Laura Gómez', 'dpto2', '2222', 'resident', 'dpto2', '45 FA 97 AC', TRUE)
ON CONFLICT (username) DO NOTHING;
