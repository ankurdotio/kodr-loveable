import { body, param } from 'express-validator';

/** Validation rules for creating a project. */
export const createProjectValidator = [
  body('name')
    .isString().withMessage('Enter a project name').bail()
    .trim()
    .isLength({ min: 2, max: 80 }).withMessage('Project name must be 2-80 characters'),
];

/** Validation rules for project ID route parameters. */
export const projectIdParamValidator = [
  param('projectId').isMongoId().withMessage('Invalid project ID'),
];
