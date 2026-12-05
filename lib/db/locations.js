// ================================================================
//  lib/db/locations.js — تسجيل موقع الطفل (QR Scan)
//  - recordLocation: الدالة الرئيسية
//  - logScan: تسجيل في ScanLogs
//  - reverseGeocode: تحويل lat/lng لعنوان (3-tier fallback)
//  ⚠️ بعد Migration: ScanLogs.timestamp + last_location_email_sent = timestamptz
//  ✅ الكتابة: nowUTC() | العرض في الإيميل: nowEgyptDisplay()
// ================================================================

import { supabaseAdmin } from '../supabase.js';
import { TABLES, COLS_CHILDREN } from './tables.js';
import { validateOneTimeToken } from './tokens.js';
import { notifyFamily } from '../notify.js';
import { cacheGet, cachePut } from '../cache.js';

// ============================================================
//  🕐 دوال الوقت
// ============================================================
function nowUTC() {
  // ⚠️ للكتابة في timestamptz — UTC ISO
  return new Date().toISOString();
}

function nowEgyptDisplay() {
  // ⚠️ للعرض فقط (إيميلات) — Cairo local string
  return new Date().toLocaleString('sv-SE', {
    timeZone: 'Africa/Cairo',
    hour12: false
  }).replace('T', ' ');
}

// ============================================================
//  🔍 isInvalidCoord
// ============================================================
function isInvalidCoord(value) {
  if (value === null || value === undefined || value === '') return true;
  const str = String(value).trim().toUpperCase();
  return ['REFUSED', 'FAILED', 'UNAVAILABLE', 'UNDEFINED', 'NULL', 'NAN', '#NUM!'].includes(str);
}

// ============================================================
//  🌍 reverseGeocode — 3-tier fallback
// ============================================================
export async function reverseGeocode(lat, lng) {
  // تحويل لأرقام
  const latNum = parseFloat(String(lat).replace(/[٫،]/g, '.').replace(/,/g, '.'));
  const lngNum = parseFloat(String(lng).replace(/[٫،]/g, '.').replace(/,/g, '.'));

  if (isNaN(latNum) || isNaN(lngNum)) return 'إحداثيات غير صالحة';

  // ===== 1. Nominatim =====
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latNum}&lon=${lngNum}&accept-language=ar&zoom=16&addressdetails=1`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'KidCode-EG/3.0 (https://kidcode-eg.com; support@kidcode-eg.com)' }
    });
    const data = await resp.json();
    if (data && data.display_name && !data.display_name.includes('nominatim')) {
      return data.display_name;
    }
  } catch (e) { console.warn('Nominatim:', e.message); }

  // ===== 2. BigDataCloud =====
  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${latNum}&longitude=${lngNum}&localityLanguage=ar`;
    const resp = await fetch(url);
    const data = await resp.json();
    if (data && (data.locality || data.city)) {
      const parts = [data.locality, data.city, data.principalSubdivision, data.countryName].filter(v => v);
      if (parts.length) return parts.join('، ');
    }
  } catch (e) { console.warn('BigDataCloud:', e.message); }

  // ===== 3. Maps.co =====
  try {
    const url = `https://geocode.maps.co/reverse?lat=${latNum}&lon=${lngNum}&format=json&accept-language=ar`;
    const resp = await fetch(url);
    const data = await resp.json();
    if (data && data.display_name) return data.display_name;
  } catch (e) { console.warn('Maps.co:', e.message); }

  // ===== 4. Fallback — رابط خرائط =====
  return `https://maps.google.com/?q=${latNum},${lngNum}`;
}

// ============================================================
//  📝 logScan — تسجيل في ScanLogs
// ============================================================
export async function logScan(params) {
  try {
    const { childID, token, lat, lng, source, userAgent, clientIP, address } = params;

    const { error } = await supabaseAdmin
      .from(TABLES.SCAN_LOGS)
      .insert({
        // ✅ UTC ISO — timestamptz يفهمها صح
        timestamp: nowUTC(),
        child_id: childID,
        latitude: (lat !== null && lat !== undefined && lat !== '') ? String(lat) : 'REFUSED',
        longitude: (lng !== null && lng !== undefined && lng !== '') ? String(lng) : 'REFUSED',
        location_source: source || 'unknown',
        user_agent: userAgent || 'unknown',
        address: String(address || '').trim(),
        ip: clientIP || 'UNKNOWN'
      });

    if (error) {
      console.error('❌ [logScan]', error.message);
      return { success: false };
    }

    console.log(`📍 [logScan] ${childID} | ${source} | address: ${(address || '').substring(0, 40)}...`);
    return { success: true };

  } catch (e) {
    console.error('❌ [logScan]', e.message);
    return { success: false };
  }
}

// ============================================================
//  🚀 recordLocation — الدالة الرئيسية
//  ✅ ISSUE-70: التحقق الفعلي من demoToken + فحص lat/lng صارم
//             + إزالة تسجيل params الحساسة في الـ logs
// ============================================================
export async function recordLocation(params) {
  try {
    const childID = String(params.childID || '').trim();
    const token = String(params.token || '').trim();
    // ✅ ISSUE-70: lat/lng يُحولان إلى string بأمان قبل الفحص
    const lat = params.lat;
    const lng = params.lng;
    const source = String(params.source || 'gps_manual').trim();
    const userAgent = String(params.userAgent || '').trim();
    const clientIP = String(params.clientIP || 'UNKNOWN').trim();
    const demoToken = String(params.demoToken || '').trim();
    const accuracy = params.accuracy || null;

    // 1. تحقق من المدخلات
    const missing = [];
    if (!childID) missing.push('childID');
    if (!token) missing.push('token');
    if (lat === undefined || lat === null || lat === '') missing.push('lat');
    if (lng === undefined || lng === null || lng === '') missing.push('lng');

    if (missing.length > 0) {
      // ✅ ISSUE-70: لا نطبع params كاملة (تحوي token + موقع)
      console.log(`❌ [recordLocation] missing fields: ${missing.join(', ')}`);
      return { success: false, error: 'missing_data', missing };
    }

    // 2. فحص المصادقة — مساران: Demo أو Session عادي
    let demoSession = null;

    if (demoToken) {
      // ✅ ISSUE-70: التحقق الفعلي من demoToken (كان يُتجاهل تماماً)
      try {
        const { getDemoSession } = await import('./demo.js');
        demoSession = await getDemoSession(demoToken);
      } catch (e) {
        console.warn(`⚠️ [recordLocation] demoSession lookup failed: ${e.message}`);
      }

      if (!demoSession) {
        console.log(`🚫 [recordLocation] demoToken غير موجود أو منتهي`);
        return { success: false, error: 'invalid_demo_token' };
      }
    } else {
      // المسار العادي: توكن لمرة واحدة
      const tokenData = await validateOneTimeToken(token);
      if (!tokenData) {
        console.log(`🚫 [recordLocation] التوكن غير موجود أو منتهي`);
        return { success: false, error: 'invalid_token', reason: 'token_invalid_or_expired' };
      }
      if (tokenData.childID !== childID) {
        console.log(`🚫 [recordLocation] التوكن لطفل آخر`);
        return { success: false, error: 'invalid_token', reason: 'child_mismatch' };
      }
    }

    const cacheId = demoToken || token;

    // 3. هل نسجّل في ScanLogs؟
    let shouldLog = false;
    let sourceForLog = source;

    if (demoToken) {
      shouldLog = false;
    } else if (source === 'periodic_tick') {
      shouldLog = true;
    } else if (source.startsWith('auto_')) {
      const pageOpenKey = 'page_open_logged_' + cacheId;
      if (!cacheGet(pageOpenKey)) {
        shouldLog = true;
        sourceForLog = 'page_open';
        cachePut(pageOpenKey, '1', 600);
      }
    } else if (source.startsWith('gps_') || source.startsWith('manual_')) {
      shouldLog = true;
    }

    // 4. ✅ ISSUE-70: فحص صارم للإحداثيات (regex بدلاً من parseFloat وحده)
    //     يمنع "30.1<script>" من المرور.
    const latStr = String(lat).trim();
    const lngStr = String(lng).trim();
    const LAT_LNG_REGEX = /^-?\d{1,3}(\.\d{1,10})?$/;

    const isInvalidCoords =
      isInvalidCoord(latStr) || isInvalidCoord(lngStr) ||
      !LAT_LNG_REGEX.test(latStr) || !LAT_LNG_REGEX.test(lngStr);

    const latNum = isInvalidCoords ? NaN : parseFloat(latStr);
    const lngNum = isInvalidCoords ? NaN : parseFloat(lngStr);

    // فحص النطاق الجغرافي الصحيح (-90..90 / -180..180)
    const inRange = !isInvalidCoords &&
      latNum >= -90 && latNum <= 90 &&
      lngNum >= -180 && lngNum <= 180;

    const coordsOk = inRange;

    // 5. منطق الإشعارات
    const emailCountKey = 'loc_email_count_' + cacheId;
    const currentEmailCount = parseInt(cacheGet(emailCountKey) || '0', 10);
    const MAX_SESSION_EMAILS = 2;

    let shouldSendNotification = false;

    if (coordsOk) {
      if (source.startsWith('manual_') || source.startsWith('gps_')) {
        shouldSendNotification = true;
      } else if (currentEmailCount < MAX_SESSION_EMAILS) {
        shouldSendNotification = true;
        cachePut(emailCountKey, String(currentEmailCount + 1), 600);
      } else {
        console.log(`⏳ [recordLocation] reached MAX_SESSION_EMAILS`);
      }
    }

    // 6. reverseGeocode
    let addressText = '';
    if (coordsOk && (shouldLog || shouldSendNotification)) {
      try {
        addressText = await reverseGeocode(latNum, lngNum);
        console.log(`🌍 [recordLocation] address resolved`);
      } catch (e) {
        console.warn('⚠️ [recordLocation] reverseGeocode failed:', e.message);
      }
    }

    // 7. سجّل في ScanLogs
    if (shouldLog) {
      await logScan({
        childID,
        token,
        lat: coordsOk ? latNum : latStr,
        lng: coordsOk ? lngNum : lngStr,
        source: sourceForLog,
        userAgent,
        clientIP,
        address: addressText
      });
    }

    // 8. لو الإحداثيات غير صالحة
    if (!coordsOk) {
      console.log(`⏳ [recordLocation] invalid coords (rejected by regex/range)`);
      return { success: true };
    }

    // 9. حدّث LAST_LOCATION
    if (!demoToken) {
      try {
        const updates = {
          [COLS_CHILDREN.last_location]: `${latNum},${lngNum}`
        };
        if (shouldSendNotification) {
          updates[COLS_CHILDREN.last_location_email_sent] = nowUTC();
        }

        const { error: updateError } = await supabaseAdmin
          .from(TABLES.CHILDREN)
          .update(updates)
          .eq(COLS_CHILDREN.child_id, childID);

        if (updateError) {
          console.error(`❌ [recordLocation] LAST_LOCATION update failed:`, updateError.message);
        } else {
          console.log(`✅ [recordLocation] LAST_LOCATION updated`);
        }
      } catch (updateErr) {
        console.error('❌ [recordLocation] LAST_LOCATION exception:', updateErr.message);
      }
    }

    // 10. أرسل الإشعار
    if (shouldSendNotification) {
      try {
        const locationLink = `https://maps.google.com/?q=${latNum},${lngNum}`;

        if (demoToken && demoSession) {
          // ✅ ISSUE-70: نستخدم demoSession المحقق مسبقاً (لا استعلام مكرر)
          if (demoSession.email) {
            const { sendLocationEmail } = await import('../email/brevo.js');
            const isFollowup = source === 'periodic_tick';
            const scanTime = nowEgyptDisplay();

            await sendLocationEmail(
              demoSession.email,
              childID,
              demoSession.name || 'طفل تجريبي',
              locationLink,
              scanTime,
              addressText,
              clientIP,
              isFollowup
            );

            console.log(`📧 [recordLocation] demo email sent`);
          }
        } else {
          // المسار العادي
          const notifyResult = await notifyFamily({
            childID,
            eventType: 'location',
            eventData: {
              locationLink,
              addressText,
              accuracy,
              clientIP,
              demoToken
            }
          });

          console.log(`📨 [recordLocation] notifyFamily: channel=${notifyResult.channel || '?'}`);
        }

      } catch (notifyErr) {
        console.error('❌ [recordLocation] notify:', notifyErr.message);
      }
    }

    // 11. نجاح
    return { success: true };

  } catch (err) {
    console.error('❌ [recordLocation]', err.message);
    return { success: false, error: 'internal_error' };
  }
}

// ============================================================
//  ✅ ISSUE-69 (Phase 2a): تسجيل موقع بجلسة مُصادَقة
//  - السيرفر يستخرج childID من TempTokens
//  - لا ثقة بـ childID المُرسَل من العميل
// ============================================================
export async function recordLocationBySession(params) {
  const cleanToken = String(params.sessionToken || '').trim();
  if (!cleanToken) {
    return { success: false, error: 'invalid_token' };
  }

  // التحقق من التوكن
  const tokenData = await validateOneTimeToken(cleanToken);
  if (!tokenData) {
    return { success: false, error: 'invalid_token' };
  }

  // استدعاء recordLocation بالـ childID المشتق
  return await recordLocation({
    childID: tokenData.childID,
    token: cleanToken,
    lat: params.lat,
    lng: params.lng,
    source: params.source || 'unknown',
    accuracy: params.accuracy || null,
    userAgent: params.userAgent || 'UNKNOWN',
    clientIP: params.clientIP || 'UNKNOWN',
    demoToken: ''
  });
}