const { query } = require('../config/database');
const { getCached, setCached, deleteCached } = require('../config/cache');

/**
 * Get user profile by ID
 * @param {number} userId - The ID of the user
 * @returns {Promise<Object|null>} - User profile without sensitive data
 */
const getUserProfile = async (userId) => {
  const result = await query(
    `
      SELECT
        id,
        username,
        email,
        avatar_url,
        theme_color,
        created_at,
        updated_at
      FROM Users
      WHERE id = $1
    `,
    [userId]
  );

  return result.rows[0] || null;
};

/**
 * Update user profile
 * @param {number} userId - The ID of the user
 * @param {Object} data - Update data { username, email, avatar_url, theme_color }
 * @returns {Promise<Object>} - Updated user profile
 */
const updateUserProfile = async (userId, data) => {
  if (data.username || data.email) {
    const params = [userId];
    const conditions = [];

    if (data.username) {
      params.push(data.username);
      conditions.push(`username = $${params.length}`);
    }
    if (data.email) {
      params.push(data.email);
      conditions.push(`email = $${params.length}`);
    }

    const checkResult = await query(
      `SELECT id FROM Users WHERE id != $1 AND (${conditions.join(' OR ')})`,
      params
    );

    if (checkResult.rows.length > 0) {
      const error = new Error('Username or email already exists');
      error.statusCode = 409;
      throw error;
    }
  }

  const params = [];
  const setClauses = [];

  if (data.username) {
    params.push(data.username);
    setClauses.push(`username = $${params.length}`);
  }
  if (data.email) {
    params.push(data.email);
    setClauses.push(`email = $${params.length}`);
  }
  if (data.avatar_url !== undefined) {
    params.push(data.avatar_url);
    setClauses.push(`avatar_url = $${params.length}`);
  }
  if (data.theme_color !== undefined) {
    params.push(data.theme_color);
    setClauses.push(`theme_color = $${params.length}`);
  }

  if (setClauses.length > 0) {
    setClauses.push('updated_at = NOW()');
    params.push(userId);
    await query(
      `UPDATE Users SET ${setClauses.join(', ')} WHERE id = $${params.length}`,
      params
    );
  }

  return getUserProfile(userId);
};

const DEFAULT_PREFERENCES = {
  kanban_column_order: null,
  default_task_view: 'list',
  default_sort: 'dueDateAsc',
  sidebar_collapsed: false,
  my_tasks_filters: null,
};

/**
 * Fetch per-user UI/workspace preferences from PostgreSQL (with in-memory cache).
 */
const getUserPreferences = async (userId) => {
  const cacheKey = `prefs:u:${userId}`;
  const cached = getCached(cacheKey);
  if (cached !== undefined) return cached;

  const result = await query(
    `
      SELECT user_id, kanban_column_order, default_task_view, default_sort, sidebar_collapsed, my_tasks_filters, updated_at
      FROM user_preferences
      WHERE user_id = $1
    `,
    [userId]
  );

  const prefs = result.rows[0] ? { ...DEFAULT_PREFERENCES, ...result.rows[0] } : { user_id: userId, ...DEFAULT_PREFERENCES };
  setCached(cacheKey, prefs, 120);
  return prefs;
};

/**
 * Upsert per-user UI/workspace preferences so settings persist across Google re-logins & devices.
 */
const updateUserPreferences = async (userId, updates = {}) => {
  const current = await getUserPreferences(userId);
  const next = {
    kanban_column_order:
      updates.kanban_column_order !== undefined ? updates.kanban_column_order : current.kanban_column_order,
    default_task_view:
      updates.default_task_view !== undefined ? updates.default_task_view : current.default_task_view,
    default_sort:
      updates.default_sort !== undefined ? updates.default_sort : current.default_sort,
    sidebar_collapsed:
      updates.sidebar_collapsed !== undefined ? Boolean(updates.sidebar_collapsed) : Boolean(current.sidebar_collapsed),
    my_tasks_filters:
      updates.my_tasks_filters !== undefined ? updates.my_tasks_filters : current.my_tasks_filters,
  };

  const result = await query(
    `
      INSERT INTO user_preferences
        (user_id, kanban_column_order, default_task_view, default_sort, sidebar_collapsed, my_tasks_filters, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, NOW())
      ON CONFLICT (user_id)
      DO UPDATE SET
        kanban_column_order = EXCLUDED.kanban_column_order,
        default_task_view = EXCLUDED.default_task_view,
        default_sort = EXCLUDED.default_sort,
        sidebar_collapsed = EXCLUDED.sidebar_collapsed,
        my_tasks_filters = EXCLUDED.my_tasks_filters,
        updated_at = NOW()
      RETURNING user_id, kanban_column_order, default_task_view, default_sort, sidebar_collapsed, my_tasks_filters, updated_at
    `,
    [
      userId,
      next.kanban_column_order ? JSON.stringify(next.kanban_column_order) : null,
      next.default_task_view,
      next.default_sort,
      next.sidebar_collapsed,
      next.my_tasks_filters ? JSON.stringify(next.my_tasks_filters) : null,
    ]
  );

  const saved = { ...DEFAULT_PREFERENCES, ...result.rows[0] };
  setCached(`prefs:u:${userId}`, saved, 120);
  return saved;
};

module.exports = {
  getUserProfile,
  updateUserProfile,
  getUserPreferences,
  updateUserPreferences,
};
