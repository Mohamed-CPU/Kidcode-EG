// ================================================================
//  lib/db/app-config.js — قراءة/كتابة جدول AppConfig
//  الجدول: key (PK) / value / created_at
// ================================================================

import { supabaseAdmin } from '../supabase.js';
import { TABLES, COLS_APPCONFIG } from './tables.js';

// ============================================================
//  📖 قراءة مفاتيح (أو الكل)
//  @param {string[]|null} keys - قائمة مفاتيح، أو null للكل
//  @returns {Promise<{success:boolean, config:Object, error?:string}>}
// ============================================================
export async function getAppConfig(keys = null) {
  try {
    let query = supabaseAdmin
      .from(TABLES.APP_CONFIG)
      .select(`${COLS_APPCONFIG.key},${COLS_APPCONFIG.value}`);

    if (Array.isArray(keys) && keys.length > 0) {
      query = query.in(COLS_APPCONFIG.key, keys);
    }

    const { data, error } = await query;
    if (error) throw error;

    const config = {};
    (data || []).forEach(row => {
      config[row[COLS_APPCONFIG.key]] = row[COLS_APPCONFIG.value];
    });

    return { success: true, config };

  } catch (e) {
    console.error('❌ [AppConfig] getAppConfig:', e.message);
    return { success: false, error: e.message, config: {} };
  }
}

// ============================================================
//  📖 قراءة مفتاح واحد
// ============================================================
export async function getAppConfigValue(key) {
  const result = await getAppConfig([key]);
  return result.success ? (result.config[key] ?? null) : null;
}

// ============================================================
//  ✏️ كتابة/تحديث قيمة مفتاح (Upsert)
//  ⚠️ بنبعت created_at يدويًا كـ fallback لو العمود NOT NULL بدون default
// ============================================================
export async function setAppConfigValue(key, value) {
  try {
    const { error } = await supabaseAdmin
      .from(TABLES.APP_CONFIG)
      .upsert(
        {
          [COLS_APPCONFIG.key]: key,
          [COLS_APPCONFIG.value]: String(value),
          [COLS_APPCONFIG.created_at]: new Date().toISOString()
        },
        { onConflict: COLS_APPCONFIG.key }
      );

    if (error) throw error;
    return { success: true };

  } catch (e) {
    console.error('❌ [AppConfig] setAppConfigValue:', e.message);
    return { success: false, error: e.message };
  }
}

// ============================================================
//  ➖ decrementRemainingOffers — ✅ #25 ATOMIC
//  - optimistic lock: UPDATE ... WHERE value = oldValue
//  - Postgres row lock prevents double-decrement
//  - retries on race (max 5 attempts)
//  - initializes to default 30 if key missing (preserves old behavior)
// ============================================================
export async function decrementRemainingOffers() {
  const KEY = 'remaining_offers';
  const DEFAULT_VALUE = 30;
  const MAX_RETRIES = 5;

  try {
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      // 1. Read current value + raw string (needed for optimistic lock)
      const { data: row, error: readErr } = await supabaseAdmin
        .from(TABLES.APP_CONFIG)
        .select(`${COLS_APPCONFIG.key},${COLS_APPCONFIG.value}`)
        .eq(COLS_APPCONFIG.key, KEY)
        .maybeSingle();

      if (readErr) {
        console.error(`❌ [AppConfig] decrement read (attempt ${attempt + 1}):`, readErr.message);
        return { success: false, error: readErr.message };
      }

      // 2. Key missing → initialize to DEFAULT_VALUE - 1 (atomic via PK conflict)
      if (!row) {
        const initValue = String(DEFAULT_VALUE - 1);
        const { error: insErr } = await supabaseAdmin
          .from(TABLES.APP_CONFIG)
          .insert({
            [COLS_APPCONFIG.key]: KEY,
            [COLS_APPCONFIG.value]: initValue,
            [COLS_APPCONFIG.created_at]: new Date().toISOString()
          });

        if (!insErr) {
          console.log(`✅ [AppConfig] initialized remaining_offers=${initValue}`);
          return { success: true, remainingOffers: DEFAULT_VALUE - 1 };
        }

        // PK conflict = someone else inserted first → retry
        const isConflict = insErr.code === '23505' ||
                          (insErr.message && insErr.message.includes('duplicate key'));
        if (isConflict) {
          console.warn(`⚠️ [AppConfig] init race (attempt ${attempt + 1}) — retrying`);
          continue;
        }
        return { success: false, error: insErr.message };
      }

      // 3. Parse current
      const rawValue = String(row[COLS_APPCONFIG.value] ?? '');
      const current = parseInt(rawValue || '0', 10);

      if (isNaN(current) || current <= 0) {
        return { success: false, error: 'no_offers_remaining', remainingOffers: 0 };
      }

      const newValue = String(current - 1);

      // 4. ✅ Optimistic UPDATE: WHERE value = oldValue
      //    - Postgres locks the row for the first UPDATE
      //    - Second UPDATE sees value changed → WHERE fails → 0 rows → retry
      const { data: updated, error: updErr } = await supabaseAdmin
        .from(TABLES.APP_CONFIG)
        .update({ [COLS_APPCONFIG.value]: newValue })
        .eq(COLS_APPCONFIG.key, KEY)
        .eq(COLS_APPCONFIG.value, rawValue)   // ← the lock: only if unchanged
        .select(COLS_APPCONFIG.value);

      if (updErr) {
        console.error(`❌ [AppConfig] decrement update (attempt ${attempt + 1}):`, updErr.message);
        return { success: false, error: updErr.message };
      }

      if (updated && updated.length > 0) {
        console.log(`✅ [AppConfig] remaining_offers: ${current} → ${newValue}`);
        return { success: true, remainingOffers: current - 1 };
      }

      // 0 rows → someone else changed value → retry
      console.warn(`⚠️ [AppConfig] decrement race (attempt ${attempt + 1}/${MAX_RETRIES}) — retrying`);
    }

    return { success: false, error: 'max_retries_exceeded' };

  } catch (e) {
    console.error('❌ [AppConfig] decrement exception:', e.message);
    return { success: false, error: e.message };
  }
}