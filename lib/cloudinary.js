// ================================================================
//  lib/cloudinary.js — تكامل Cloudinary (رفع/حذف/تحويل)
//  - fetch مباشر (بدون SDK)
//  - Signature SHA1 موثّق
//  - يدعم image + raw (PDF/Word/Excel)
//  - يدعم type: 'authenticated' (صور الأطفال المحمية)
// ================================================================

import crypto from 'crypto';

const CLOUDINARY_BASE = 'https://api.cloudinary.com/v1_1';

// ============================================================
//  🔧 getConfig — قراءة env vars
// ============================================================
function getConfig() {
  const cloudName = String(process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = String(process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = String(process.env.CLOUDINARY_API_SECRET || '').trim();
  if (!cloudName || !apiKey || !apiSecret) {
    return null;
  }
  return { cloudName, apiKey, apiSecret };
}

// ============================================================
//  ✅ isCloudinaryConfigured — فحص عام
// ============================================================
export function isCloudinaryConfigured() {
  return getConfig() !== null;
}

// ============================================================
//  🔐 signParams — توليد signature لطلبات الـ API (SHA1 hex)
//  - المعاملات تُرتَّب أبجدياً
//  - تُدمج بـ & ثم يُضاف api_secret
// ============================================================
function signParams(params, apiSecret) {
  const sorted = Object.keys(params)
    .sort()
    .map(k => k + '=' + params[k])
    .join('&');
  return crypto.createHash('sha1').update(sorted + apiSecret).digest('hex');
}

// ============================================================
//  🎯 detectResourceType — تحديد نوع المورد
//  - صورة → image
//  - غير ذلك → raw (PDF/Word/Excel)
// ============================================================
export function detectResourceType(fileName, mimeType) {
  const name = String(fileName || '').toLowerCase();
  const mime = String(mimeType || '').toLowerCase();
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/.test(name)) {
    return 'image';
  }
  return 'raw';
}

// ============================================================
//  📤 uploadToCloudinary — رفع ملف
//  - base64 (data URL أو نص base64)
//  - type: 'authenticated' → ملف محمي (لا يُعرض إلا برابط موقّع)
//  - يعيد { url, publicId, bytes, format, resourceType }
// ============================================================
export async function uploadToCloudinary({ base64, resourceType, fileName, folder, tags, type }) {
  try {
    const config = getConfig();
    if (!config) {
      console.error('[cloudinary] متغيرات البيئة ناقصة');
      return { success: false, error: 'cloudinary_config_missing' };
    }

    if (!base64) {
      return { success: false, error: 'missing_file' };
    }

    // 1. النوع
    const resource = resourceType === 'raw' ? 'raw' : 'image';

    // 2. المجلد الافتراضي
    const targetFolder = folder || (
      resource === 'image'
        ? 'kidcode/emails/images'
        : 'kidcode/emails/files'
    );

    // 3. public_id آمن
    let publicIdBase = '';
    if (fileName) {
      publicIdBase = String(fileName)
        .replace(/\.[^.]+$/, '')
        .replace(/[^\w-]/g, '_')
        .substring(0, 60);
    }

    // ✅ لو صور أطفال أو QR، نستخدم الاسم بس من غير suffix عشان نمنع التكرار
    const isFixedName = targetFolder.includes('children') || targetFolder.includes('qr_codes');
    let publicId;

    if (isFixedName && publicIdBase) {
      publicId = publicIdBase; // KC-31102
    } else {
      const uniqueSuffix = Date.now().toString(36);
      publicId = publicIdBase ? publicIdBase + '_' + uniqueSuffix : 'file_' + uniqueSuffix;
    }

    const timestamp = Math.floor(Date.now() / 1000);

    // 4. التواقيع
    const signedParams = {
      folder: targetFolder,
      public_id: publicId,
      timestamp
    };
    if (type) signedParams.type = type;

    // ✅ لو الاسم ثابت، نضيف overwrite عشان نستبدل القديم
    if (isFixedName) {
      signedParams.overwrite = true;
    }
    if (tags) signedParams.tags = tags;

    const signature = signParams(signedParams, config.apiSecret);

    // 5. جسم الطلب
    // ✅ إضافة المقدمة لو مش موجودة عشان Cloudinary ميفتكرش إنه URL
    let fileData = String(base64);
    if (!fileData.startsWith('data:')) {
      fileData = 'data:image/jpeg;base64,' + fileData;
    }

    const body = {
      file: fileData,
      api_key: config.apiKey,
      timestamp,
      signature,
      folder: targetFolder,
      public_id: publicId
    };
    if (tags) body.tags = tags;
    if (isFixedName) body.overwrite = true;
    if (type) body.type = type;

    // 6. الإرسال
    const url = CLOUDINARY_BASE + '/' + config.cloudName + '/' + resource + '/upload';

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    let data = {};
    const text = await response.text();
    try {
      data = JSON.parse(text);
    } catch (e) {
      data = { __rawText: text.substring(0, 500) };
    }

    if (!response.ok) {
      console.error('[cloudinary] upload failed:', {
        status: response.status,
        error: data.error
      });
      return {
        success: false,
        error: (data.error && data.error.message) || 'upload_failed',
        status: response.status
      };
    }

    console.log('✅ [cloudinary] uploaded:', data.public_id, '(', data.bytes, 'bytes )');

    return {
      success: true,
      url: data.secure_url,
      publicId: data.public_id,
      bytes: data.bytes,
      format: data.format || '',
      resourceType: data.resource_type,
      originalName: fileName || ''
    };

  } catch (e) {
    console.error('[cloudinary] upload exception:', e.message);
    return { success: false, error: e.message };
  }
}

// ============================================================
//  🗑️ deleteFromCloudinary — حذف ملف
//  - لو type لم يُحدَّد: يجرّب authenticated ثم upload
//    (الصور المحمية لا تُحذف بدون type=authenticated)
// ============================================================
export async function deleteFromCloudinary({ publicId, resourceType, type }) {
  try {
    const config = getConfig();
    if (!config) {
      return { success: false, error: 'cloudinary_config_missing' };
    }
    if (!publicId) {
      return { success: false, error: 'missing_public_id' };
    }

    const resource = resourceType === 'raw' ? 'raw' : 'image';
    const url = CLOUDINARY_BASE + '/' + config.cloudName + '/' + resource + '/destroy';
    const typesToTry = type ? [type] : ['authenticated', 'upload'];

    let lastError = 'delete_failed';

    for (const t of typesToTry) {
      const timestamp = Math.floor(Date.now() / 1000);
      const signedParams = { public_id: publicId, timestamp, type: t };
      const signature = signParams(signedParams, config.apiSecret);

      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          public_id: publicId,
          type: t,
          api_key: config.apiKey,
          timestamp,
          signature
        })
      });

      let data = {};
      try { data = await response.json(); } catch (e) {}

      if (response.ok && data.result === 'ok') {
        console.log('✅ [cloudinary] deleted:', publicId, '(' + t + ')');
        return { success: true, type: t };
      }

      lastError = data.result || (data.error && data.error.message) || 'delete_failed';
    }

    console.warn('[cloudinary] delete failed:', publicId, lastError);
    return { success: false, error: lastError };

  } catch (e) {
    console.error('[cloudinary] delete exception:', e.message);
    return { success: false, error: e.message };
  }
}

// ============================================================
//  🖼️ buildOptimizedImageUrl — تحسين رابط الصورة (للصور العامة فقط)
//  - يضيف w_, q_auto, f_auto تلقائياً
//  - إذا لم يكن Cloudinary public URL → يعيد كما هو
// ============================================================
export function buildOptimizedImageUrl(url, width) {
  if (!url || typeof url !== 'string') return url;
  if (!url.includes('/image/upload/')) return url;
  const w = parseInt(width, 10) || 600;
  return url.replace(
    '/image/upload/',
    '/image/upload/w_' + w + ',q_auto,f_auto/'
  );
}

// ============================================================
//  🔍 extractPublicId — استخراج public_id من رابط Cloudinary
//  يدعم: /upload/  و  /authenticated/ (بما فيها s--SIG--)
//  مثال: .../authenticated/s--AbCdEfGh--/v123/kidcode/children/KC-1.jpg
//  الناتج: kidcode/children/KC-1
// ============================================================
export function extractPublicId(url) {
  if (!url || typeof url !== 'string') return null;
  if (!url.includes('cloudinary.com')) return null;

  let parts;
  if (url.includes('/upload/')) {
    parts = url.split('/upload/');
  } else if (url.includes('/authenticated/')) {
    parts = url.split('/authenticated/');
  } else {
    return null;
  }

  if (parts.length !== 2) return null;

  let path = parts[1].split('?')[0].split('#')[0];

  // إزالة التوقيع s--XXXX--/ لو موجود
  path = path.replace(/^s--[^/]+--\//, '');

  // إزالة رقم الإصدار لو موجود (زي v1794141365/)
  path = path.replace(/^v\d+\//, '');

  // إزالة الامتداد (زي .jpg أو .png)
  const dotIndex = path.lastIndexOf('.');
  if (dotIndex !== -1) {
    path = path.substring(0, dotIndex);
  }

  return path;
}

// ============================================================
//  🔐 getSignedImageUrl — رابط عرض للصور
//  - رابط قديم عام (/upload/)       → يُحسَّن ويُرجَع (لحين ترحيله)
//  - رابط authenticated موقّع بالفعل → يُرجَع كما هو
//  - رابط authenticated غير موقّع    → يُوقَّع بصيغة التوصيل الصحيحة:
//        s--<أول 8 حروف من base64url(SHA1(public_id.ext + secret))>--
//  ⚠️ التوقيع دائم (لا ينتهي). الحماية: لا يمكن تخمينه بدون السر.
// ============================================================
export function getSignedImageUrl(url) {
  if (!url || typeof url !== 'string') return url;
  if (!url.includes('cloudinary.com')) return url;

  // 1. رابط قديم (public upload)
  if (url.includes('/upload/')) {
    return buildOptimizedImageUrl(url, 600);
  }

  // 2. موقّع بالفعل
  if (url.includes('/authenticated/s--')) return url;

  // 3. authenticated غير موقّع → نوقّعه
  if (!url.includes('/authenticated/')) return url;

  const config = getConfig();
  if (!config) return url;

  const tail = url.split('/authenticated/')[1].split('?')[0].split('#')[0];
  const m = tail.match(/^(?:(v\d+)\/)?(.+)$/);
  if (!m) return url;

  const version = m[1] || '';
  const pathWithExt = m[2]; // public_id.ext (هذا ما يُوقَّع، بدون النسخة)

  const signature = crypto
    .createHash('sha1')
    .update(pathWithExt + config.apiSecret)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .substring(0, 8);

  return 'https://res.cloudinary.com/' + config.cloudName +
    '/image/authenticated/s--' + signature + '--/' +
    (version ? version + '/' : '') + pathWithExt;
}