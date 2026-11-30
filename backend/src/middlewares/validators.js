const { body, param, validationResult } = require('express-validator');

/**
 * Strip ASCII null bytes without HTML-escaping characters (React escapes JSX safely).
 */
const stripNullBytes = (value) => (typeof value === 'string' ? value.replace(/\0/g, '') : value);

const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const first = errors.array()[0];
    return res.status(400).json({
      success: false,
      message: first?.msg || 'Dữ liệu gửi lên không hợp lệ.',
      errors: errors.array(),
    });
  }
  next();
};

const idParamValidation = [
  param('id').isInt({ min: 1 }).withMessage('ID không hợp lệ'),
  validate,
];

const taskCreateValidation = [
  body('title')
    .customSanitizer(stripNullBytes)
    .isString()
    .withMessage('Tiêu đề phải là chuỗi ký tự')
    .trim()
    .notEmpty()
    .withMessage('Tiêu đề công việc không được để trống')
    .isLength({ max: 255 })
    .withMessage('Tiêu đề tối đa 255 ký tự'),
  body('description')
    .optional({ values: 'null' })
    .customSanitizer(stripNullBytes)
    .isString()
    .withMessage('Mô tả phải là chuỗi ký tự')
    .isLength({ max: 10000 })
    .withMessage('Mô tả quá dài (tối đa 10.000 ký tự)'),
  body('status')
    .optional({ values: 'null' })
    .isIn(['TODO', 'IN_PROGRESS', 'COMPLETED'])
    .withMessage('Trạng thái công việc không hợp lệ'),
  body('priority')
    .optional({ values: 'null' })
    .isIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT'])
    .withMessage('Mức độ ưu tiên không hợp lệ'),
  body('categoryId')
    .optional({ values: 'null' })
    .custom((val) => val === null || val === '' || (Number.isInteger(Number(val)) && Number(val) > 0))
    .withMessage('Danh mục không hợp lệ'),
  body('dueDate')
    .optional({ values: 'null' })
    .custom((val) => {
      if (val === null || val === '') return true;
      return !Number.isNaN(new Date(val).getTime());
    })
    .withMessage('Định dạng ngày hạn không hợp lệ'),
  body('subtasks')
    .optional({ values: 'null' })
    .isArray({ max: 50 })
    .withMessage('Danh sách việc con không hợp lệ'),
  validate,
];

const taskUpdateValidation = [
  param('id').isInt({ min: 1 }).withMessage('ID công việc không hợp lệ'),
  body('title')
    .optional()
    .customSanitizer(stripNullBytes)
    .isString()
    .trim()
    .notEmpty()
    .withMessage('Tiêu đề không được để trống')
    .isLength({ max: 255 })
    .withMessage('Tiêu đề tối đa 255 ký tự'),
  body('description')
    .optional({ values: 'null' })
    .customSanitizer(stripNullBytes)
    .isString()
    .isLength({ max: 10000 })
    .withMessage('Mô tả quá dài (tối đa 10.000 ký tự)'),
  body('status')
    .optional()
    .isIn(['TODO', 'IN_PROGRESS', 'COMPLETED'])
    .withMessage('Trạng thái công việc không hợp lệ'),
  body('priority')
    .optional()
    .isIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT'])
    .withMessage('Mức độ ưu tiên không hợp lệ'),
  body('categoryId')
    .optional({ values: 'null' })
    .custom((val) => val === null || val === '' || (Number.isInteger(Number(val)) && Number(val) > 0))
    .withMessage('Danh mục không hợp lệ'),
  body('dueDate')
    .optional({ values: 'null' })
    .custom((val) => {
      if (val === null || val === '') return true;
      return !Number.isNaN(new Date(val).getTime());
    })
    .withMessage('Định dạng ngày hạn không hợp lệ'),
  body('subtasks')
    .optional({ values: 'null' })
    .isArray({ max: 50 })
    .withMessage('Danh sách việc con không hợp lệ'),
  validate,
];

const categoryValidation = [
  body('name')
    .customSanitizer(stripNullBytes)
    .isString()
    .trim()
    .notEmpty()
    .withMessage('Tên danh mục không được để trống')
    .isLength({ max: 100 })
    .withMessage('Tên danh mục tối đa 100 ký tự'),
  body('color')
    .optional({ values: 'null' })
    .isString()
    .trim()
    .isLength({ max: 20 })
    .withMessage('Mã màu tối đa 20 ký tự'),
  validate,
];

const preferencesValidation = [
  body('default_task_view')
    .optional()
    .isIn(['list', 'board', 'kanban', 'calendar'])
    .withMessage('Chế độ xem mặc định không hợp lệ'),
  body('default_sort')
    .optional()
    .isIn(['dueDateAsc', 'dueDateDesc', 'createdAtAsc', 'createdAtDesc', 'priorityDesc'])
    .withMessage('Kiểu sắp xếp không hợp lệ'),
  body('sidebar_collapsed')
    .optional()
    .isBoolean()
    .withMessage('Trạng thái sidebar không hợp lệ'),
  body('kanban_column_order')
    .optional({ values: 'null' })
    .custom((val) => val === null || (typeof val === 'object' && !Array.isArray(val)))
    .withMessage('Thứ tự cột Kanban không hợp lệ'),
  body('my_tasks_filters')
    .optional({ values: 'null' })
    .custom((val) => val === null || (typeof val === 'object' && !Array.isArray(val)))
    .withMessage('Bộ lọc không hợp lệ'),
  validate,
];

module.exports = {
  validate,
  idParamValidation,
  taskCreateValidation,
  taskUpdateValidation,
  categoryValidation,
  preferencesValidation,
};
