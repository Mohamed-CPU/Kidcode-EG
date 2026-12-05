// ================================================================
//  api/analyze-face.js - وكيل Vercel لتحليل صورة الوجه
//  يستدعي Google Cloud Vision API ويعيد جميع البيانات اللازمة
//  للتحقق من جودة الصورة (الزوايا، المعالم، الإضاءة، الحجم، عدد الوجوه)
//  ✅ ISSUE-42: CORS مقيد + حد حجم + rate-limit بالـ IP + منع تسريب تفاصيل Google
// ================================================================

const VISION_API_KEY = process.env.VISION_API_KEY;

// ✅ CORS — النطاقات المسموحة فقط
const ALLOWED_ORIGINS = [
  'https://www.kidcode-eg.com',
  'https://kidcode-eg.com'
];

// ✅ حد الحجم الأقصى للصورة (2MB قبل base64 => ~2.7MB بعد base64)
const MAX_BASE64_LENGTH = 3 * 1024 * 1024;

// ✅ rate-limit بسيط في الذاكرة لكل instance (طبقة أولى — ليست مثالية على serverless)
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 10;
const ipHits = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  let entry = ipHits.get(ip);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    ipHits.set(ip, entry);
  }
  entry.count += 1;
  // تنظيف دوري (لتجنب نمو الخريطة)
  if (ipHits.size > 1000) {
    for (const [key, val] of ipHits) {
      if (now >= val.resetAt) ipHits.delete(key);
    }
  }
  return entry.count <= RATE_LIMIT_MAX_REQUESTS;
}

function getClientIP(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.headers['x-real-ip'] || 'UNKNOWN';
}

export default async function handler(req, res) {
    // ✅ 1. CORS — نطاقات محددة فقط (وليس *)
    const origin = req.headers.origin || '';
    if (ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');

    if (req.method === 'OPTIONS') {
        return res.status(204).end();
    }

    // ✅ 2. منع الاستدعاء من أصل غير مسموح (إلا لو Origin غير موجود — طلبات server-to-server)
    if (origin && !ALLOWED_ORIGINS.includes(origin)) {
        return res.status(403).json({ success: false, error: 'forbidden_origin' });
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'method_not_allowed' });
    }

    // ✅ 3. فحص الإعدادات
    if (!VISION_API_KEY) {
        console.error('❌ VISION_API_KEY missing in env');
        return res.status(500).json({ success: false, error: 'service_unavailable' });
    }

    // ✅ 4. rate-limit بالـ IP
    const clientIP = getClientIP(req);
    if (!checkRateLimit(clientIP)) {
        return res.status(429).json({
            success: false,
            error: 'rate_limited',
            message: 'عدد كبير من الطلبات. حاول بعد دقيقة.'
        });
    }

    try {
        const { image } = req.body || {};

        if (!image || typeof image !== 'string') {
            return res.status(400).json({ success: false, error: 'missing_image' });
        }

        // ✅ 5. حد الحجم قبل أي معالجة
        if (image.length > MAX_BASE64_LENGTH) {
            return res.status(413).json({
                success: false,
                error: 'image_too_large',
                message: 'الصورة كبيرة جداً (الحد الأقصى 2 ميجابايت).'
            });
        }

        // ✅ 6. تنظيف الـ Base64 والتحقق من صلاحيته
        let cleanBase64 = image;
        if (image.includes(',')) {
            cleanBase64 = image.split(',')[1];
        }
        // فحص أن الـ base64 صالح (أحرف Base64 فقط)
        if (!/^[A-Za-z0-9+/=\s]+$/.test(cleanBase64)) {
            return res.status(400).json({ success: false, error: 'invalid_image_data' });
        }

        // ✅ 7. استدعاء Vision — المفتاح في الهيدر (ليس في URL — لا يظهر في السجلات)
        const url = 'https://vision.googleapis.com/v1/images:annotate';

        const payload = {
            requests: [{
                image: { content: cleanBase64 },
                features: [{ type: 'FACE_DETECTION', maxResults: 10 }]
            }]
        };

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': VISION_API_KEY
            },
            body: JSON.stringify(payload)
        });

        const data = await response.json();

        // ✅ 8. معالجة الأخطاء — بدون تسريب تفاصيل Google للعميل
        if (!response.ok) {
            console.error('❌ Vision API error:', {
                status: response.status,
                code: data?.error?.code,
                message: data?.error?.message
            });
            return res.status(502).json({
                success: false,
                error: 'vision_service_error'
            });
        }

        // ✅ 9. استخراج الوجوه
        const faceAnnotations = data.responses?.[0]?.faceAnnotations || [];
        const faceCount = faceAnnotations.length;

        if (faceCount === 0) {
            return res.status(200).json({
                success: false,
                error: 'no_face_detected',
                faceCount: 0,
                detectionConfidence: 0
            });
        }

        const face = faceAnnotations[0];

        // ✅ 10. مربع الوجه
        const vertices = face.boundingPoly?.vertices || [];
        let faceBoundingBox = { x: 0, y: 0, width: 0, height: 0 };
        if (vertices.length === 4) {
            const xs = vertices.map(v => v.x || 0);
            const ys = vertices.map(v => v.y || 0);
            const minX = Math.min(...xs);
            const maxX = Math.max(...xs);
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            faceBoundingBox = {
                x: minX,
                y: minY,
                width: maxX - minX,
                height: maxY - minY
            };
        }

        // ✅ 11. إرجاع البيانات (بدون `details` أو أي حقول Google الخام)
        return res.status(200).json({
            success: true,
            faceCount: faceCount,
            detectionConfidence: face.detectionConfidence || 0,
            landmarkingConfidence: face.landmarkingConfidence || 0,
            rollAngle: face.rollAngle || 0,
            panAngle: face.panAngle || 0,
            tiltAngle: face.tiltAngle || 0,
            blurredLikelihood: face.blurredLikelihood || 'UNKNOWN',
            headwearLikelihood: face.headwearLikelihood || 'UNKNOWN',
            underExposedLikelihood: face.underExposedLikelihood || 'UNKNOWN',
            faceBoundingBox: faceBoundingBox
        });

    } catch (error) {
        // ✅ 12. لا تسريب لرسالة الخطأ الحقيقية للعميل
        console.error('❌ Proxy error:', error.message);
        return res.status(500).json({
            success: false,
            error: 'proxy_error'
        });
    }
}