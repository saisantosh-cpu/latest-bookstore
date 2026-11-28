
import { randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getVerifiedAdmin } from './_lib/verifyAdmin.js';
import { rateLimit } from './_lib/rateLimit.js';
import { parseJsonBody } from './_lib/validate.js';

const MAX_FILE_SIZE = 5 * 1024 * 1024;

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const admin = await getVerifiedAdmin(req);
  if (!admin) {
    return res.status(403).json({
      error: 'Not authorized to upload images.',
    });
  }

  if (
    !(await rateLimit(req, res, {
      key: 'upload-image',
      max: 20,
      windowMs: 60_000,
      identity: admin.uid,
      failClosed: true,
    }))
  ) {
    return;
  }

  const body = parseJsonBody(req, res, {
    allowed: ['fileType', 'fileSize'],
    maxBytes: 1024,
  });

  if (!body) return;

  const { fileType, fileSize } = body;

  if (!Object.hasOwn(MIME_TO_EXT, fileType)) {
    return res.status(400).json({
      error: 'Choose a JPG, PNG, WEBP, or GIF image.',
    });
  }

  const size = Number(fileSize);
  if (!Number.isFinite(size) || size <= 0 || size > MAX_FILE_SIZE) {
    return res.status(400).json({
      error: 'Image must be smaller than or equal to 5 MB.',
    });
  }

  const { AWS_REGION, S3_BUCKET_NAME, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } =
    process.env;

  if (
    !AWS_REGION ||
    !S3_BUCKET_NAME ||
    !AWS_ACCESS_KEY_ID ||
    !AWS_SECRET_ACCESS_KEY
  ) {
    return res.status(503).json({
      error: 'S3 image upload is not configured on the server.',
    });
  }

  try {
    const s3 = new S3Client({
      region: AWS_REGION,
      credentials: {
        accessKeyId: AWS_ACCESS_KEY_ID,
        secretAccessKey: AWS_SECRET_ACCESS_KEY,
      },
    });

    const key = `book-covers/${randomUUID()}.${MIME_TO_EXT[fileType]}`;

    const command = new PutObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      ContentType: fileType,
    });

    const uploadUrl = await getSignedUrl(s3, command, {
      expiresIn: 60,
    });

    const imageUrl =
      `https://${S3_BUCKET_NAME}.s3.${AWS_REGION}.amazonaws.com/` +
      key.split('/').map(encodeURIComponent).join('/');

    return res.status(200).json({
      uploadUrl,
      imageUrl,
      key,
      contentType: fileType,
    });
  } catch (error) {
    console.error('S3 upload URL generation failed:', error);
    return res.status(500).json({
      error: 'Could not prepare the image upload. Please try again.',
    });
  }
}
