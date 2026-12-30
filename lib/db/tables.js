// ================================================================
//  lib/db/tables.js — خريطة أسماء الجداول والأعمدة في Supabase
//  ⚠️ كل الأعمدة lowercase (حسب تصدير CSV)
// ================================================================

// ============================================================
//  📋 أسماء الجداول
// ============================================================
export const TABLES = {
  CHILDREN:          'KidCode-eg',
  MARKETERS:         'MarketersUnified',
  TEMP_TOKENS:       'TempTokens',
  PENDING_LINKS:     'TelegramPendingLinks',
  DEMO_SESSIONS:     'DemoSessions',
  FACE_FEATURES:     'FaceFeatures',
  SCAN_LOGS:         'ScanLogs',
  MISSING_REPORTS:   'MissingReports',
  NEWSLETTER:        'NewsletterSubscribers',
  FAMILY_SESSIONS:   'FamilySessions',
  LOGIN_ATTEMPTS:    'LoginAttempts',
  FAMILY_RESET_TOKENS:      'FamilyResetTokens',
  PASSWORD_RESET_ATTEMPTS:  'PasswordResetAttempts',
  CHILD_EDIT_LOG:           'ChildEditLog',
  APP_CONFIG:               'AppConfig',
  UNLINK_OTPS:              'UnlinkOTPs',
  REVOKED_CHILD_IDS:        'RevokedChildIds',
  ADMINS:               'AdminAccounts',
  ADMIN_SESSIONS:       'AdminSessions',
  ADMIN_LOGIN_ATTEMPTS: 'AdminLoginAttempts',
  ADMIN_AUDIT_LOG:      'AdminAuditLog',
  ADMIN_PASSWORD_RESETS: 'AdminPasswordResets',
  ADMIN_LOGIN_LINKS:    'AdminLoginLinks',
  ADMIN_LINK_CODES:     'AdminLinkCodes',
  ADMIN_RECOVERY_CODES: 'AdminRecoveryCodes',
  EMAIL_CAMPAIGNS:      'EmailCampaigns',
  EMAIL_QUEUE:          'EmailQueue',
  EMAIL_TEMPLATES:      'EmailTemplates',
  PAYMENTS:             'Payments',
  MARKETER_WITHDRAW_REQUESTS: 'MarketerWithdrawRequests',
  MARKETER_SESSIONS:    'MarketerSessions',
  MARKETER_UNLINK_OTPS: 'MarketerUnlinkOTPs',
  FACE_ANALYSIS_ATTEMPTS: 'FaceAnalysisAttempts',
  RATE_LIMITS: 'RateLimits',
};

// ============================================================
//  📋 أعمدة جدول KidCode-eg (كلها lowercase)
// ============================================================
export const COLS_CHILDREN = {
  timestamp: 'timestamp',
  child_id: 'child_id',
  child_token: 'child_token',
  child_link: 'child_link',
  child_name: 'child_name',
  birth_date: 'birth_date',
  age: 'age',
  child_image_url: 'child_image_url',
  google_maps: 'google_maps',
  detailed_address: 'detailed_address',
  father_phone: 'father_phone',
  mother_name: 'mother_name',
  mother_phone: 'mother_phone',
  notes: 'notes',
  email_code: 'email_code',
  plan: 'plan',
  plan_price: 'plan_price',
  status: 'status',
  expiry_date: 'expiry_date',
  registration_date: 'registration_date',
  scan_count: 'scan_count',
  last_scan: 'last_scan',
  last_location: 'last_location',
  last_location_email_sent: 'last_location_email_sent',
  last_scan_email_sent: 'last_scan_email_sent',
  qr_code_pics: 'qr_code_pics',
  marketer_id: 'marketer_id',
  email_sent: 'email_sent',
  email_retry_count: 'email_retry_count',
  payment_status: 'payment_status',
  receipt_file_id: 'receipt_file_id',
  ocr_result: 'ocr_result',
  extracted_amount: 'extracted_amount',
  discount_percent: 'discount_percent',
  original_price: 'original_price',
  telegram_linked_at: 'telegram_linked_at',
  notification_method: 'notification_method',
  telegram_chat_id: 'telegram_chat_id',
  telegram_chat_id_father: 'telegram_chat_id_father',
  telegram_chat_id_mother: 'telegram_chat_id_mother',
  telegram_linked_at_father: 'telegram_linked_at_father',
  telegram_linked_at_mother: 'telegram_linked_at_mother',
  commission_notified: 'commission_notified',
  family_password_hash: 'family_password_hash',
  family_password_set_at: 'family_password_set_at',
  court_requested: 'court_requested',
  // 🆕 حقول العمولات والسحب (Part 2)
  commission_status: 'commission_status',
  commission_withdrawal_request_id: 'commission_withdrawal_request_id',
  commission_paid_at: 'commission_paid_at',
  commission_rejection_reason: 'commission_rejection_reason',
  commission_rejected_at: 'commission_rejected_at',
  // 🆕 QR Proof-of-Possession (#06 fix)
  qr_secret_hash: 'qr_secret_hash',
  qr_version: 'qr_version',
  qr_secret_set_at: 'qr_secret_set_at',
};

// ============================================================
//  📋 أعمدة جدول MarketersUnified
// ============================================================
export const COLS_MARKETERS = {
  code: 'code',
  name: 'name',
  phone: 'phone',
  email: 'email',
  governorate: 'governorate',
  password_hash: 'password_hash',
  reset_token: 'reset_token',
  reset_token_expiry: 'reset_token_expiry',
  // 🆕 Precise "used" tracking: last consumed reset token
  last_used_reset_token: 'last_used_reset_token',
  discount_percent: 'discount_percent',
  is_active: 'is_active',
  created_at: 'created_at',
  telegram_chat_id: 'telegram_chat_id',
  telegram_linked_at: 'telegram_linked_at',
  notification_method: 'notification_method',
  // 🆕 OTP لتغيير كلمة السر من داخل الداشبورد
  password_otp: 'password_otp',
  password_otp_expires: 'password_otp_expires',
  password_pending_hash: 'password_pending_hash',
  password_otp_attempts: 'password_otp_attempts',
  // 🆕 H-37: last password change timestamp (defense in depth for session invalidation)
  password_changed_at: 'password_changed_at',
};

// ============================================================
//  📋 أعمدة جدول FaceFeatures
// ============================================================
export const COLS_FACE = {
  child_id: 'child_id',
  feature_vector: 'feature_vector',
  created_at: 'created_at',
  updated_at: 'updated_at',
  is_active: 'is_active',
};

// ============================================================
//  📋 أعمدة جدول AppConfig
// ============================================================
export const COLS_APPCONFIG = {
  key: 'key',
  value: 'value',
  created_at: 'created_at',
};

// ============================================================
//  📋 أعمدة جدول EmailTemplates (✅ جديد)
// ============================================================
export const COLS_EMAIL_TEMPLATES = {
  id: 'id',
  name: 'name',
  category: 'category',
  subject: 'subject',
  body_html: 'body_html',
  is_active: 'is_active',
  created_by: 'created_by',
  created_at: 'created_at',
  updated_at: 'updated_at'
};

// ============================================================
//  📋 أعمدة جدول MarketerWithdrawRequests (✅ جديد)
// ============================================================
export const COLS_WITHDRAW = {
  id: 'id',
  request_id: 'request_id',
  marketer_code: 'marketer_code',
  marketer_name: 'marketer_name',
  marketer_email: 'marketer_email',
  amount: 'amount',
  method: 'method',
  transfer_number: 'transfer_number',
  status: 'status',
  rejection_reason: 'rejection_reason',
  cancellation_reason: 'cancellation_reason',
  screenshot_url: 'screenshot_url',
  admin_notes: 'admin_notes',
  processed_by: 'processed_by',
  created_at: 'created_at',
  updated_at: 'updated_at',
  sent_at: 'sent_at',
};

// ============================================================
//  📋 أعمدة جدول MarketerSessions (✅ جديد)
// ============================================================
export const COLS_MARKETER_SESSIONS = {
  id: 'id',
  session_token: 'session_token',
  marketer_code: 'marketer_code',
  ip_address: 'ip_address',
  user_agent: 'user_agent',
  created_at: 'created_at',
  expires_at: 'expires_at',
  status: 'status',
};

// ============================================================
//  📋 أعمدة جدول MarketerUnlinkOTPs (✅ جديد)
// ============================================================
export const COLS_MARKETER_UNLINK_OTPS = {
  id: 'id',
  marketer_code: 'marketer_code',
  otp_code: 'otp_code',
  expires_at: 'expires_at',
  used: 'used',
  attempts: 'attempts',
  created_at: 'created_at',
};

// ============================================================
//  📋 أعمدة جدول RateLimits
// ============================================================
export const COLS_RATE_LIMITS = {
  scope: 'scope',
  key: 'key',
  count: 'count',
  reset_at: 'reset_at',
};