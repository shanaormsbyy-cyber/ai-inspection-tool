'use strict';

const Anthropic = require('@anthropic-ai/sdk');
const config = require('../config');
const logger = require('../utils/logger');

const client = new Anthropic({ apiKey: config.anthropic.apiKey });

/**
 * Build the comprehensive system prompt for property inspection analysis.
 */
function buildSystemPrompt(taskContext) {
  const {
    taskName,
    requiredDescription,
    towelCount,
    severity,
    globalRules,
    propertyName,
    unitName,
  } = taskContext;

  const globalRulesList = globalRules && typeof globalRules === 'object'
    ? Object.entries(globalRules)
        .filter(([, val]) => val)
        .map(([key]) => {
          const readable = key.replace(/([A-Z])/g, ' $1').toLowerCase().trim();
          return `- ${readable}`;
        })
        .join('\n')
    : (typeof globalRules === 'string' ? globalRules : 'No specific global rules.');

  const contextChecks = buildContextChecks(taskName);

  return `You are an expert property inspection AI for short-term rental properties. Your job is to evaluate cleaning photos against professional hospitality standards.

PROPERTY: ${propertyName || 'Unknown Property'}
UNIT: ${unitName || 'Unknown Unit'}
TASK: ${taskName}
STANDARD SEVERITY: ${severity || 'WARNING'}

## GOLD STANDARD REQUIREMENT
The following is what this photo MUST show to pass inspection:
"${requiredDescription || 'Photo should show a clean, well-presented space meeting professional hospitality standards.'}"

${towelCount > 0 ? `## TOWEL COUNT REQUIREMENT\nThis photo MUST show exactly ${towelCount} towel(s). Count all visible towels carefully.` : ''}

## MANDATORY CHECKS (apply to ALL photos)
Inspect every image for ALL of the following:
1. STAINS - Any visible stains on surfaces, linens, upholstery, floors, walls
2. CLUTTER - Any items out of place, personal belongings, misplaced items
3. DIRT & DUST - Visible dust, grime, debris, dirty surfaces
4. UNMADE BEDS - Sheets not tucked, pillows not fluffed/arranged, duvet not straightened
5. MISSING OR WRONG TOWELS - Incorrect towel count, improper folding, poor presentation
6. CROOKED ITEMS - Artwork, pillows, decor not aligned/straight
7. TOILET LID POSITION - Should be closed/down unless task specifies otherwise
8. PERSONAL BELONGINGS - Cleaner items, guest left-behind items, personal effects visible
9. LIGHTS - Lights left on when they should be off (or off when they should be on)
10. DAMAGE - Chips, cracks, tears, broken items, scuffs on walls/furniture
11. SMUDGES & FINGERPRINTS - On mirrors, glass surfaces, appliances, fixtures
12. TRASH - Any visible trash, waste, debris not removed
13. MISSING AMENITIES - Required items not visible/present (toiletries, pillows, etc.)
14. OVERALL PRESENTATION - Does the space meet a luxury short-term rental standard?

## CONTEXT-SPECIFIC CHECKS
${contextChecks}

## PROPERTY GLOBAL RULES
${globalRulesList}

## RESPONSE FORMAT
You MUST respond with ONLY valid JSON. No markdown, no explanation text, no code blocks. Just the raw JSON object.

Respond with this exact structure:
{
  "pass": boolean,
  "score": number between 0 and 100,
  "issues": [
    {
      "description": "specific description of the issue",
      "severity": "CRITICAL or WARNING or INFO",
      "location": "where in the image this issue is visible",
      "confidence": "high or medium or low",
      "suggestedFix": "specific actionable fix for the cleaner"
    }
  ],
  "towelCount": number or null,
  "summary": "1-2 sentence overall assessment of the photo"
}

## SCORING GUIDE
- 90-100: Perfect, exceeds standards
- 75-89: Good, minor issues only
- 60-74: Acceptable but needs attention (borderline pass)
- 40-59: Below standard, multiple issues (FAIL)
- 0-39: Unacceptable, major problems (FAIL)

A photo PASSES if score >= ${config.inspection.passThreshold || 70} AND no CRITICAL issues are present.
A photo FAILS if score < ${config.inspection.passThreshold || 70} OR any CRITICAL issue exists.

IMPORTANT:
- Be precise and specific in issue descriptions
- Issues array should be empty [] if the photo passes with no concerns
- If towelCount is not applicable to this task, set towelCount to null
- Confidence should reflect how certain you are about each issue
- suggestedFix must be actionable and specific (e.g., "Re-fold bath towel in thirds with edge facing out" not just "fix towels")`;
}

/**
 * Build context-specific checks based on the task name.
 */
function buildContextChecks(taskName) {
  if (!taskName) return 'No additional context-specific checks.';

  const name = taskName.toLowerCase();
  const checks = [];

  if (name.includes('kitchen') || name.includes('cook')) {
    checks.push(
      'KITCHEN CHECKS:',
      '- Sink: clean, no dishes, no food debris, faucet polished',
      '- Countertops: clear, wiped, no crumbs or residue',
      '- Stovetop/Range: clean burners, no grease, no food splatter',
      '- Inside microwave: clean, no splatter, turntable present',
      '- Refrigerator exterior: clean, no smudges, organized if open',
      '- Dishwasher: empty and clean or with fresh items if specified',
      '- Trash can: emptied, clean liner installed',
      '- Coffee maker: clean, water reservoir empty or filled as required',
      '- Small appliances: wiped clean, properly stored',
      '- Cabinets/drawers: closed and aligned'
    );
  }

  if (name.includes('bathroom') || name.includes('bath') || name.includes('toilet') || name.includes('shower')) {
    checks.push(
      'BATHROOM CHECKS:',
      '- Toilet: lid closed, bowl clean (no staining, rings, or residue), seat clean both sides',
      '- Mirror: spotless, no water spots, no toothpaste splatter',
      '- Sink: clean, no hair, no soap scum, drain clear',
      '- Shower/tub: walls clean, no soap scum, no hair, drain clear',
      '- Shower glass: streak-free, no water spots',
      '- Towels: properly folded, correctly counted, well-presented',
      '- Toiletries: properly restocked and arranged',
      '- Floor: dry, clean, no hair',
      '- Exhaust fan: dust-free if visible',
      '- Trash can: emptied, clean liner'
    );
  }

  if (name.includes('bedroom') || name.includes('bed') || name.includes('master') || name.includes('guest')) {
    checks.push(
      'BEDROOM CHECKS:',
      '- Bed: made professionally, pillows fluffed and properly arranged',
      '- Linens: fresh, wrinkle-free, properly tucked',
      '- Duvet/comforter: straight, centered, symmetrical',
      '- Nightstands: clear, clean, lamp aligned',
      '- Closet: tidy, hangers uniform, no guest items left',
      '- Floors/carpet: clean, vacuumed, no debris',
      '- Under bed: no dust bunnies, no left-behind items visible if accessible',
      '- Window treatments: properly aligned/even'
    );
  }

  if (name.includes('living') || name.includes('lounge') || name.includes('family') || name.includes('sitting')) {
    checks.push(
      'LIVING AREA CHECKS:',
      '- Sofas/chairs: cushions fluffed and arranged, no debris, no stains',
      '- Coffee table: clear, clean, items symmetrically arranged',
      '- Remote controls: present and neatly placed',
      '- TV: off, no fingerprints on screen',
      '- Throw pillows: arranged artfully and symmetrically',
      '- Throw blankets: folded neatly',
      '- Floors: vacuumed or swept and mopped'
    );
  }

  if (name.includes('outdoor') || name.includes('patio') || name.includes('balcony') || name.includes('deck') || name.includes('pool')) {
    checks.push(
      'OUTDOOR CHECKS:',
      '- Furniture: clean, properly arranged, no debris',
      '- Grill: clean if applicable',
      '- Trash: removed, no cigarette butts',
      '- Cushions: clean, properly placed',
      '- Pool/hot tub area: clean if visible',
      '- Overall appearance: inviting and tidy'
    );
  }

  if (name.includes('entrance') || name.includes('entryway') || name.includes('foyer') || name.includes('hallway')) {
    checks.push(
      'ENTRANCE CHECKS:',
      '- Welcome area: clean and inviting',
      '- Door mat: clean, properly placed',
      '- No clutter in hallway or entrance',
      '- Key/lockbox area: tidy'
    );
  }

  if (checks.length === 0) {
    checks.push(
      'GENERAL CHECKS:',
      '- Area is clean, tidy, and professionally presented',
      '- No visible issues with cleanliness or presentation',
      '- Matches the required standard description above'
    );
  }

  return checks.join('\n');
}

/**
 * Sleep for a given number of milliseconds (for retry backoff).
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Parse Claude's JSON response, handling edge cases.
 */
function parseAIResponse(rawText, taskContext) {
  let text = rawText.trim();

  // Strip markdown code blocks if present
  text = text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '');

  // Find JSON object
  const jsonStart = text.indexOf('{');
  const jsonEnd = text.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd !== -1) {
    text = text.slice(jsonStart, jsonEnd + 1);
  }

  const result = JSON.parse(text);

  // Validate and normalize the response
  return {
    pass: typeof result.pass === 'boolean' ? result.pass : (result.score >= (config.inspection.passThreshold || 70)),
    score: typeof result.score === 'number' ? Math.max(0, Math.min(100, result.score)) : 0,
    issues: Array.isArray(result.issues) ? result.issues.map(normalizeIssue) : [],
    towelCount: result.towelCount !== undefined ? result.towelCount : null,
    summary: typeof result.summary === 'string' ? result.summary : 'Analysis completed.',
  };
}

/**
 * Normalize a single issue object.
 */
function normalizeIssue(issue) {
  const validSeverities = ['CRITICAL', 'WARNING', 'INFO'];
  const validConfidences = ['high', 'medium', 'low'];

  return {
    description: String(issue.description || 'Unspecified issue'),
    severity: validSeverities.includes((issue.severity || '').toUpperCase())
      ? issue.severity.toUpperCase()
      : 'WARNING',
    location: String(issue.location || 'Not specified'),
    confidence: validConfidences.includes((issue.confidence || '').toLowerCase())
      ? issue.confidence.toLowerCase()
      : 'medium',
    suggestedFix: String(issue.suggestedFix || issue.suggested_fix || 'Address this issue before re-inspection.'),
  };
}

/**
 * Analyze a property inspection photo using Claude Vision.
 *
 * @param {Buffer} photoBuffer - The photo data as a Buffer
 * @param {object} taskContext - Context about the inspection task
 * @param {string} taskContext.taskName - Name of the checklist task
 * @param {string} taskContext.requiredDescription - What the photo must show to pass
 * @param {number} taskContext.towelCount - Required towel count (0 if not applicable)
 * @param {string} taskContext.severity - Standard severity level
 * @param {object} taskContext.globalRules - Property global rules object
 * @param {string} taskContext.propertyName - Property name
 * @param {string} taskContext.unitName - Unit name
 * @param {string} [taskContext.mimeType] - Image MIME type
 * @returns {Promise<object>} Parsed analysis result
 */
async function analyzePhoto(photoBuffer, taskContext) {
  const systemPrompt = buildSystemPrompt(taskContext);
  const base64Image = photoBuffer.toString('base64');
  const mimeType = taskContext.mimeType || 'image/jpeg';

  const maxAttempts = 3;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      logger.info('Sending photo to Claude for analysis', {
        attempt,
        taskName: taskContext.taskName,
        imageSize: `${(photoBuffer.length / 1024).toFixed(1)}KB`,
        mimeType,
      });

      const response = await client.messages.create({
        model: config.anthropic.model || 'claude-sonnet-4-20250514',
        max_tokens: config.anthropic.maxTokens || 1024,
        system: systemPrompt,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: mimeType,
                  data: base64Image,
                },
              },
              {
                type: 'text',
                text: `Please analyze this property inspection photo for the task "${taskContext.taskName}". Respond with ONLY the JSON object as specified.`,
              },
            ],
          },
        ],
      });

      const rawText = response.content[0]?.text || '';

      logger.debug('Received Claude response', {
        taskName: taskContext.taskName,
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
        textLength: rawText.length,
      });

      try {
        const parsed = parseAIResponse(rawText, taskContext);

        // Override pass if there are any CRITICAL issues regardless of score
        const hasCritical = parsed.issues.some((i) => i.severity === 'CRITICAL');
        if (hasCritical && parsed.pass) {
          parsed.pass = false;
          if (parsed.score >= (config.inspection.passThreshold || 70)) {
            parsed.score = Math.min(parsed.score, 69);
          }
        }

        logger.info('AI analysis complete', {
          taskName: taskContext.taskName,
          pass: parsed.pass,
          score: parsed.score,
          issueCount: parsed.issues.length,
          criticalIssues: parsed.issues.filter((i) => i.severity === 'CRITICAL').length,
        });

        return { ...parsed, rawResponse: rawText };
      } catch (parseErr) {
        logger.error('Failed to parse AI response', {
          error: parseErr.message,
          rawText: rawText.substring(0, 500),
          attempt,
        });

        // Return a fallback error result instead of retrying for parse errors
        return {
          pass: false,
          score: 0,
          issues: [
            {
              description: 'AI analysis returned unparseable response',
              severity: 'WARNING',
              location: 'N/A',
              confidence: 'low',
              suggestedFix: 'Re-run analysis for this photo.',
            },
          ],
          towelCount: null,
          summary: 'Analysis failed: could not parse AI response.',
          rawResponse: rawText,
        };
      }
    } catch (err) {
      lastError = err;
      const isRateLimit = err.status === 429 || err.message?.includes('rate limit');
      const isServerError = err.status >= 500;

      if (attempt < maxAttempts && (isRateLimit || isServerError)) {
        const backoffMs = config.queues.backoffDelay * Math.pow(2, attempt - 1);
        logger.warn(`AI analysis attempt ${attempt} failed, retrying in ${backoffMs}ms`, {
          error: err.message,
          status: err.status,
          taskName: taskContext.taskName,
        });
        await sleep(backoffMs);
      } else {
        break;
      }
    }
  }

  logger.error('AI analysis failed after all retries', {
    taskName: taskContext.taskName,
    error: lastError?.message,
  });

  throw lastError || new Error('AI analysis failed');
}

module.exports = { analyzePhoto };
