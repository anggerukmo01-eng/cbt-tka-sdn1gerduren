/* ============================================================================
 * config.js — CBT TKA SDN 1 GERDUREN 2026 (Irisan D-1)
 * ----------------------------------------------------------------------------
 * Berisi HANYA Project URL + ANON key proyek Supabase cbt-tka-sdn1gerduren.
 * Anon key memang dirancang untuk dipakai di kode frontend (publik).
 * Keamanan data dijaga oleh RLS + fungsi RPC `api` di database, bukan oleh
 * kerahasiaan key ini.
 *
 * JANGAN PERNAH menulis service_role key, JWT secret, atau kata sandi
 * apa pun di berkas ini.
 * ========================================================================== */

window.CBT_CONFIG = {
  SUPABASE_URL: 'https://dyayqjgtxxmwucqoyrkv.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR5YXlxamd0eHhtd3VjcW95cmt2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5MTE1MDMsImV4cCI6MjExMjQ4NzUwM30.QyzDWcQlkhDOcPaVJsDJ0Lt3wHRlYBnP3cBjSLde5Vg'
};
