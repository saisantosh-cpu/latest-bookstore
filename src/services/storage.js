
import { auth } from '../firebase/config';

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const ALLOWED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
];

export const uploadBookCoverImage = async (file) => {
  if (!file) {
    throw new Error('No file selected.');
  }

  if (!ALLOWED_TYPES.includes(file.type)) {
    throw new Error('Choose a JPG, PNG, WEBP, or GIF image.');
  }

  if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
    throw new Error('Image must be smaller than or equal to 5 MB.');
  }

  if (!auth?.currentUser) {
    throw new Error('Sign in as an admin to upload images.');
  }

  const idToken = await auth.currentUser.getIdToken();

  const signRes = await fetch('/api/upload-image', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      fileType: file.type,
      fileSize: file.size,
    }),
  });

  const signData = await signRes.json().catch(() => ({}));

  if (!signRes.ok) {
    throw new Error(
      signData?.error || 'Could not authorize the image upload.'
    );
  }

  const { uploadUrl, imageUrl, contentType } = signData;

  if (!uploadUrl || !imageUrl || contentType !== file.type) {
    throw new Error('The server returned an invalid upload response.');
  }

  const uploadRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': contentType,
    },
    body: file,
  });

  if (!uploadRes.ok) {
    throw new Error(
      `S3 upload failed (HTTP ${uploadRes.status}). Check S3 CORS and IAM permissions.`
    );
  }

  return imageUrl;
};
