'use strict';

const axios = require('axios');
const config = require('../config');
const logger = require('../utils/logger');

/**
 * Create an authenticated Axios instance for Breezeway API.
 */
const breezeywayClient = axios.create({
  baseURL: config.breezeway.baseUrl,
  timeout: 30000,
  headers: {
    'Authorization': `Bearer ${config.breezeway.apiKey}`,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  },
});

// Request interceptor for logging
breezeywayClient.interceptors.request.use(
  (req) => {
    logger.debug('Breezeway API request', {
      method: req.method.toUpperCase(),
      url: req.url,
    });
    return req;
  },
  (err) => Promise.reject(err)
);

// Response interceptor for error handling
breezeywayClient.interceptors.response.use(
  (res) => res,
  (err) => {
    const status = err.response?.status;
    const message = err.response?.data?.message || err.message;
    logger.error('Breezeway API error', {
      status,
      message,
      url: err.config?.url,
    });
    return Promise.reject(err);
  }
);

/**
 * Fetch checklist details by ID.
 * @param {string} checklistId
 * @returns {Promise<object>}
 */
async function getChecklist(checklistId) {
  try {
    const { data } = await breezeywayClient.get(`/checklists/${checklistId}`);
    logger.info('Fetched Breezeway checklist', { checklistId });
    return data;
  } catch (err) {
    logger.error('Failed to fetch checklist', { checklistId, error: err.message });
    throw new Error(`Breezeway getChecklist(${checklistId}): ${err.message}`);
  }
}

/**
 * Fetch all items for a checklist (with photos).
 * @param {string} checklistId
 * @returns {Promise<Array>}
 */
async function getChecklistItems(checklistId) {
  try {
    const { data } = await breezeywayClient.get(`/checklists/${checklistId}/items`);
    const items = data.items || data.data || data || [];
    logger.info('Fetched Breezeway checklist items', {
      checklistId,
      count: items.length,
    });
    return items;
  } catch (err) {
    logger.error('Failed to fetch checklist items', { checklistId, error: err.message });
    throw new Error(`Breezeway getChecklistItems(${checklistId}): ${err.message}`);
  }
}

/**
 * Download photo bytes from a Breezeway CDN URL.
 * @param {string} photoUrl
 * @returns {Promise<Buffer>}
 */
async function downloadPhoto(photoUrl) {
  try {
    const response = await axios.get(photoUrl, {
      responseType: 'arraybuffer',
      timeout: 30000,
      headers: {
        Authorization: `Bearer ${config.breezeway.apiKey}`,
        'User-Agent': 'AI-Inspection-Tool/1.0',
      },
      maxContentLength: 20 * 1024 * 1024,
    });
    const buffer = Buffer.from(response.data);
    logger.debug('Downloaded Breezeway photo', {
      url: photoUrl.substring(0, 80),
      size: `${(buffer.length / 1024).toFixed(1)}KB`,
    });
    return buffer;
  } catch (err) {
    logger.error('Failed to download Breezeway photo', {
      url: photoUrl.substring(0, 80),
      error: err.message,
    });
    throw new Error(`Breezeway downloadPhoto: ${err.message}`);
  }
}

/**
 * Fetch property details by Breezeway property ID.
 * @param {string} propertyId
 * @returns {Promise<object>}
 */
async function getProperty(propertyId) {
  try {
    const { data } = await breezeywayClient.get(`/properties/${propertyId}`);
    logger.info('Fetched Breezeway property', { propertyId });
    return data;
  } catch (err) {
    logger.error('Failed to fetch Breezeway property', { propertyId, error: err.message });
    throw new Error(`Breezeway getProperty(${propertyId}): ${err.message}`);
  }
}

/**
 * Fetch unit details by Breezeway unit ID.
 * @param {string} unitId
 * @returns {Promise<object>}
 */
async function getUnit(unitId) {
  try {
    const { data } = await breezeywayClient.get(`/units/${unitId}`);
    logger.info('Fetched Breezeway unit', { unitId });
    return data;
  } catch (err) {
    logger.error('Failed to fetch Breezeway unit', { unitId, error: err.message });
    throw new Error(`Breezeway getUnit(${unitId}): ${err.message}`);
  }
}

/**
 * List all properties (with pagination).
 * @param {object} [params] - Query params like page, per_page
 * @returns {Promise<Array>}
 */
async function listProperties(params = {}) {
  try {
    const { data } = await breezeywayClient.get('/properties', { params });
    return data.properties || data.data || data || [];
  } catch (err) {
    logger.error('Failed to list Breezeway properties', { error: err.message });
    throw new Error(`Breezeway listProperties: ${err.message}`);
  }
}

module.exports = {
  getChecklist,
  getChecklistItems,
  downloadPhoto,
  getProperty,
  getUnit,
  listProperties,
};
