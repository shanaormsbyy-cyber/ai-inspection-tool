'use strict';

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { v4: uuidv4 } = require('uuid');
const config = require('../config');
const logger = require('../utils/logger');

// Conditionally require AWS SDK (only if S3 is configured)
let S3Client, PutObjectCommand, GetObjectCommand;
if (config.storage.s3Bucket) {
  try {
    const awsS3 = require('@aws-sdk/client-s3');
    S3Client = awsS3.S3Client;
    PutObjectCommand = awsS3.PutObjectCommand;
    GetObjectCommand = awsS3.GetObjectCommand;
  } catch (_) {
    logger.warn('AWS SDK not installed. Falling back to local storage.');
  }
}

/**
 * Determine if S3 mode is active.
 */
function isS3Mode() {
  return !!(config.storage.s3Bucket && S3Client);
}

/**
 * Get or create S3 client instance.
 */
let s3Client = null;
function getS3Client() {
  if (!s3Client) {
    s3Client = new S3Client({
      region: config.storage.s3Region,
      credentials: config.storage.s3AccessKeyId
        ? {
            accessKeyId: config.storage.s3AccessKeyId,
            secretAccessKey: config.storage.s3SecretAccessKey,
          }
        : undefined,
    });
  }
  return s3Client;
}

/**
 * Ensure local upload directory exists.
 */
function ensureLocalDir() {
  const dir = config.storage.localPath;
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/**
 * Upload a photo buffer to storage.
 * @param {Buffer} buffer - The photo data
 * @param {string} filename - Desired filename
 * @param {string} [contentType] - MIME type
 * @returns {Promise<string>} Public URL or local path
 */
async function uploadPhoto(buffer, filename, contentType = 'image/jpeg') {
  if (isS3Mode()) {
    return uploadToS3(buffer, filename, contentType);
  }
  return saveLocally(buffer, filename);
}

/**
 * Upload to AWS S3.
 */
async function uploadToS3(buffer, filename, contentType) {
  const key = `inspections/${Date.now()}_${filename}`;
  const client = getS3Client();

  const command = new PutObjectCommand({
    Bucket: config.storage.s3Bucket,
    Key: key,
    Body: buffer,
    ContentType: contentType,
    ACL: 'public-read',
  });

  await client.send(command);
  const url = `https://${config.storage.s3Bucket}.s3.${config.storage.s3Region}.amazonaws.com/${key}`;
  logger.info('Photo uploaded to S3', { key, url });
  return url;
}

/**
 * Save file to local filesystem.
 */
async function saveLocally(buffer, filename) {
  const dir = ensureLocalDir();
  const safeName = `${Date.now()}_${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  const filePath = path.join(dir, safeName);

  await fs.promises.writeFile(filePath, buffer);
  logger.info('Photo saved locally', { path: filePath });

  // Return public URL or local path
  if (config.storage.baseUrl) {
    return `${config.storage.baseUrl}/uploads/${safeName}`;
  }
  return filePath;
}

/**
 * Download a photo from a remote URL and return buffer + base64.
 * @param {string} url - Remote photo URL
 * @returns {Promise<{ buffer: Buffer, base64: string, mimeType: string }>}
 */
async function downloadPhoto(url) {
  logger.debug('Downloading photo', { url: url.substring(0, 100) });

  const headers = {
    'User-Agent': 'AI-Inspection-Tool/1.0',
  };

  // Add Breezeway auth if it looks like a Breezeway URL
  if (url.includes('breezeway') && config.breezeway.apiKey) {
    headers['Authorization'] = `Bearer ${config.breezeway.apiKey}`;
  }

  const response = await axios.get(url, {
    responseType: 'arraybuffer',
    headers,
    timeout: 30000,
    maxContentLength: 20 * 1024 * 1024, // 20MB max
  });

  const buffer = Buffer.from(response.data);
  const base64 = buffer.toString('base64');

  // Detect MIME type from Content-Type header or URL
  let mimeType = response.headers['content-type'] || 'image/jpeg';
  // Strip quality params if present
  mimeType = mimeType.split(';')[0].trim();

  // Validate it's an image
  const validMimeTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
  if (!validMimeTypes.includes(mimeType)) {
    logger.warn('Unexpected content type for photo', { mimeType, url: url.substring(0, 80) });
    mimeType = 'image/jpeg'; // Default to JPEG
  }

  logger.debug('Photo downloaded', {
    size: `${(buffer.length / 1024).toFixed(1)}KB`,
    mimeType,
  });

  return { buffer, base64, mimeType };
}

/**
 * Delete a locally stored file.
 * @param {string} filePath - Local file path
 */
async function deleteLocalFile(filePath) {
  try {
    await fs.promises.unlink(filePath);
    logger.debug('Local file deleted', { path: filePath });
  } catch (err) {
    logger.warn('Failed to delete local file', { path: filePath, error: err.message });
  }
}

module.exports = {
  uploadPhoto,
  downloadPhoto,
  deleteLocalFile,
  isS3Mode,
};
