'use strict';

const { WebClient } = require('@slack/web-api');
const config = require('../config');
const logger = require('../utils/logger');

let slackClient = null;

function getClient() {
  if (!slackClient) {
    if (!config.slack.botToken) {
      logger.warn('SLACK_BOT_TOKEN not configured. Slack notifications disabled.');
      return null;
    }
    slackClient = new WebClient(config.slack.botToken);
  }
  return slackClient;
}

/**
 * Severity emoji mapping.
 */
const SEVERITY_EMOJI = {
  CRITICAL: '🔴',
  WARNING: '🟡',
  INFO: '🔵',
};

const SEVERITY_COLOR = {
  CRITICAL: '#E53E3E',
  WARNING: '#DD6B20',
  INFO: '#3182CE',
  PASS: '#38A169',
};

/**
 * Format a score as a colored badge text.
 */
function formatScore(score) {
  if (score >= 90) return `✅ ${score}/100`;
  if (score >= 70) return `🟡 ${score}/100`;
  return `🔴 ${score}/100`;
}

/**
 * Send a failure alert to Slack for a failed inspection photo.
 *
 * @param {object} data
 * @param {string} data.channel - Slack channel
 * @param {string} data.propertyName
 * @param {string} data.unitName
 * @param {string} data.cleanerName
 * @param {string} data.taskName
 * @param {Date|string} data.submittedAt
 * @param {number} data.score
 * @param {Array} data.issues - Array of issue objects
 * @param {string} [data.photoUrl] - URL of the photo
 * @param {string} data.inspectionId
 * @param {string} data.photoId
 * @returns {Promise<{ts: string, channel: string}|null>}
 */
async function sendFailAlert(data) {
  const slack = getClient();
  if (!slack) return null;

  const channel = data.channel || config.slack.defaultChannel;
  const submittedAt = data.submittedAt
    ? new Date(data.submittedAt).toLocaleString('en-US', { timeZone: 'America/New_York' })
    : new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });

  // Determine top severity
  const hasCritical = data.issues?.some((i) => i.severity === 'CRITICAL');
  const topSeverity = hasCritical ? 'CRITICAL' : 'WARNING';

  // Build issues text
  const issuesText = data.issues && data.issues.length > 0
    ? data.issues
        .slice(0, 8) // Slack has block limits
        .map((issue) => {
          const emoji = SEVERITY_EMOJI[issue.severity] || '⚪';
          return `${emoji} *${issue.severity}* — ${issue.description}\n    📍 ${issue.location}\n    🔧 _${issue.suggestedFix}_`;
        })
        .join('\n\n')
    : '_No specific issues detected._';

  const blocks = [
    // Header
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `${hasCritical ? '🚨' : '⚠️'} Inspection Failed: ${data.unitName || 'Unit'}`,
        emoji: true,
      },
    },
    // Property info
    {
      type: 'section',
      fields: [
        {
          type: 'mrkdwn',
          text: `*Property:*\n${data.propertyName || 'Unknown'}`,
        },
        {
          type: 'mrkdwn',
          text: `*Unit:*\n${data.unitName || 'Unknown'}`,
        },
        {
          type: 'mrkdwn',
          text: `*Cleaner:*\n${data.cleanerName || 'Unknown'}`,
        },
        {
          type: 'mrkdwn',
          text: `*Task:*\n${data.taskName || 'Unknown'}`,
        },
        {
          type: 'mrkdwn',
          text: `*Score:*\n${formatScore(data.score)}`,
        },
        {
          type: 'mrkdwn',
          text: `*Submitted:*\n${submittedAt}`,
        },
      ],
    },
    { type: 'divider' },
    // Issues
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Issues Found (${data.issues?.length || 0}):*\n\n${issuesText}`,
      },
    },
  ];

  // Add photo if URL is accessible
  if (data.photoUrl && data.photoUrl.startsWith('http')) {
    blocks.push({
      type: 'image',
      title: {
        type: 'plain_text',
        text: data.taskName || 'Inspection Photo',
        emoji: true,
      },
      image_url: data.photoUrl,
      alt_text: `Inspection photo for ${data.taskName}`,
    });
  }

  blocks.push({ type: 'divider' });

  // Action buttons
  blocks.push({
    type: 'actions',
    elements: [
      {
        type: 'button',
        text: { type: 'plain_text', text: '✅ Mark Resolved', emoji: true },
        style: 'primary',
        action_id: 'resolve_alert',
        value: JSON.stringify({ photoId: data.photoId, inspectionId: data.inspectionId }),
      },
      {
        type: 'button',
        text: { type: 'plain_text', text: '🔄 Request Re-clean', emoji: true },
        action_id: 'request_reclean',
        value: JSON.stringify({ inspectionId: data.inspectionId, unitName: data.unitName }),
      },
      {
        type: 'button',
        text: { type: 'plain_text', text: '🚨 Escalate', emoji: true },
        style: 'danger',
        action_id: 'escalate_alert',
        value: JSON.stringify({ photoId: data.photoId, inspectionId: data.inspectionId }),
      },
    ],
  });

  // Context footer
  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: `Inspection ID: \`${data.inspectionId}\` | Photo ID: \`${data.photoId}\` | AI Powered by Claude`,
      },
    ],
  });

  try {
    const result = await slack.chat.postMessage({
      channel,
      text: `⚠️ Inspection Failed: ${data.taskName} at ${data.unitName} — Score: ${data.score}/100`,
      blocks,
      attachments: [
        {
          color: SEVERITY_COLOR[topSeverity],
          fallback: `Inspection failed for ${data.unitName} - Score: ${data.score}/100`,
        },
      ],
    });

    logger.info('Slack fail alert sent', {
      channel,
      ts: result.ts,
      inspectionId: data.inspectionId,
    });

    return { ts: result.ts, channel: result.channel };
  } catch (err) {
    logger.error('Failed to send Slack fail alert', {
      error: err.message,
      channel,
      inspectionId: data.inspectionId,
    });
    return null;
  }
}

/**
 * Send a pass notification to the wins channel.
 *
 * @param {object} data
 * @param {string} data.channel
 * @param {string} data.propertyName
 * @param {string} data.unitName
 * @param {string} data.cleanerName
 * @param {number} data.score
 * @param {string} data.inspectionId
 */
async function sendPassAlert(data) {
  const slack = getClient();
  if (!slack) return null;

  const channel = data.channel || config.slack.winsChannel;

  const blocks = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `✅ *Inspection Passed!*\n\n*${data.propertyName || 'Property'}* — ${data.unitName || 'Unit'}\nCleaner: ${data.cleanerName || 'Unknown'} | Score: ${formatScore(data.score)}`,
      },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `Inspection ID: \`${data.inspectionId}\``,
        },
      ],
    },
  ];

  try {
    const result = await slack.chat.postMessage({
      channel,
      text: `✅ Inspection Passed: ${data.unitName} — ${data.cleanerName} scored ${data.score}/100`,
      blocks,
      attachments: [{ color: SEVERITY_COLOR.PASS }],
    });

    logger.info('Slack pass alert sent', { channel, ts: result.ts });
    return { ts: result.ts, channel: result.channel };
  } catch (err) {
    logger.error('Failed to send Slack pass alert', { error: err.message, channel });
    return null;
  }
}

/**
 * Send daily digest summary.
 *
 * @param {object} stats
 * @param {number} stats.totalInspections
 * @param {number} stats.passRate
 * @param {number} stats.avgScore
 * @param {number} stats.criticalIssues
 * @param {Array} stats.topIssues
 * @param {Array} stats.cleanerRankings
 * @param {string} [stats.channel]
 */
async function sendDailyDigest(stats) {
  const slack = getClient();
  if (!slack) return null;

  const channel = stats.channel || config.inspection.dailyDigestChannel;
  const date = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

  const passRateEmoji = stats.passRate >= 90 ? '🟢' : stats.passRate >= 70 ? '🟡' : '🔴';

  // Top issues text
  const topIssuesText = stats.topIssues && stats.topIssues.length > 0
    ? stats.topIssues
        .slice(0, 5)
        .map((issue, i) => `${i + 1}. ${issue.description} (${issue.count}x)`)
        .join('\n')
    : 'No issues recorded.';

  // Cleaner rankings text
  const cleanerText = stats.cleanerRankings && stats.cleanerRankings.length > 0
    ? stats.cleanerRankings
        .slice(0, 5)
        .map((c, i) => {
          const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
          return `${medal} ${c.name} — ${c.passRate}% pass rate, avg ${c.avgScore}/100 (${c.total} inspections)`;
        })
        .join('\n')
    : 'No cleaner data available.';

  const blocks = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `📊 Daily Inspection Digest — ${date}`,
        emoji: true,
      },
    },
    {
      type: 'section',
      fields: [
        {
          type: 'mrkdwn',
          text: `*Total Inspections:*\n${stats.totalInspections || 0}`,
        },
        {
          type: 'mrkdwn',
          text: `*Pass Rate:*\n${passRateEmoji} ${stats.passRate || 0}%`,
        },
        {
          type: 'mrkdwn',
          text: `*Average Score:*\n${stats.avgScore || 0}/100`,
        },
        {
          type: 'mrkdwn',
          text: `*Critical Issues:*\n${stats.criticalIssues > 0 ? `🔴 ${stats.criticalIssues}` : `✅ None`}`,
        },
      ],
    },
    { type: 'divider' },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Top Issues Today:*\n${topIssuesText}`,
      },
    },
    { type: 'divider' },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Cleaner Performance:*\n${cleanerText}`,
      },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `AI Property Inspection Tool | Generated automatically`,
        },
      ],
    },
  ];

  try {
    const result = await slack.chat.postMessage({
      channel,
      text: `📊 Daily Inspection Digest: ${stats.totalInspections} inspections, ${stats.passRate}% pass rate`,
      blocks,
    });

    logger.info('Daily digest sent to Slack', { channel, ts: result.ts });
    return { ts: result.ts, channel: result.channel };
  } catch (err) {
    logger.error('Failed to send daily digest', { error: err.message, channel });
    return null;
  }
}

/**
 * Handle Slack interactivity payload (button clicks).
 *
 * @param {object} payload - Slack interactivity payload
 * @returns {Promise<object>} Response data
 */
async function handleInteractivity(payload) {
  const action = payload.actions?.[0];
  if (!action) return { ok: false, error: 'No action found' };

  logger.info('Slack interactivity action', {
    actionId: action.action_id,
    userId: payload.user?.id,
    userName: payload.user?.name,
  });

  let value;
  try {
    value = typeof action.value === 'string' ? JSON.parse(action.value) : action.value;
  } catch (_) {
    value = { raw: action.value };
  }

  switch (action.action_id) {
    case 'resolve_alert':
      return { action: 'resolve', data: value, userId: payload.user?.id };

    case 'request_reclean':
      return { action: 'reclean', data: value, userId: payload.user?.id };

    case 'escalate_alert':
      // Send to escalation channel
      await escalateToChannel(payload, value);
      return { action: 'escalate', data: value, userId: payload.user?.id };

    default:
      logger.warn('Unknown Slack action', { actionId: action.action_id });
      return { action: 'unknown', actionId: action.action_id };
  }
}

/**
 * Escalate an alert to the escalation channel.
 */
async function escalateToChannel(payload, value) {
  const slack = getClient();
  if (!slack) return;

  const escalationChannel = config.slack.escalationChannel;
  const userName = payload.user?.name || 'Unknown user';
  const originalMessage = payload.message?.text || 'Inspection alert';

  try {
    await slack.chat.postMessage({
      channel: escalationChannel,
      text: `🚨 *ESCALATED* by ${userName}\n\nOriginal alert: ${originalMessage}`,
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `🚨 *ESCALATED* by <@${payload.user?.id}>\n\n*Original:* ${originalMessage}\n\n*Inspection ID:* \`${value.inspectionId || 'N/A'}\``,
          },
        },
      ],
    });
    logger.info('Alert escalated', { channel: escalationChannel, value });
  } catch (err) {
    logger.error('Failed to escalate alert', { error: err.message });
  }
}

/**
 * Update an existing Slack message (e.g., mark as resolved).
 *
 * @param {string} channel
 * @param {string} ts - Message timestamp
 * @param {string} text - New text for the message
 * @param {Array} [blocks] - New blocks
 */
async function updateMessage(channel, ts, text, blocks) {
  const slack = getClient();
  if (!slack) return null;

  try {
    const result = await slack.chat.update({
      channel,
      ts,
      text,
      blocks: blocks || [
        {
          type: 'section',
          text: { type: 'mrkdwn', text },
        },
      ],
    });

    logger.info('Slack message updated', { channel, ts });
    return result;
  } catch (err) {
    logger.error('Failed to update Slack message', { error: err.message, channel, ts });
    return null;
  }
}

module.exports = {
  sendFailAlert,
  sendPassAlert,
  sendDailyDigest,
  handleInteractivity,
  updateMessage,
};
