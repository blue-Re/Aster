import type { TranslationKey } from './i18n';

export type TemplateCategory = 'writing' | 'coding' | 'analysis' | 'automation';
export type TemplateCategoryId = 'all' | TemplateCategory;

export type TaskTemplate = {
  id: string;
  category: TemplateCategory;
  titleKey: TranslationKey;
  descriptionKey: TranslationKey;
  promptKey: TranslationKey;
};

export const TEMPLATE_CATEGORIES: Array<{ id: TemplateCategoryId; labelKey: TranslationKey }> = [
  { id: 'all', labelKey: 'tpl.all' },
  { id: 'writing', labelKey: 'tpl.writing' },
  { id: 'coding', labelKey: 'tpl.coding' },
  { id: 'analysis', labelKey: 'tpl.analysis' },
  { id: 'automation', labelKey: 'tpl.automation' },
];

/** Starter tasks shared by the welcome screen and onboarding. */
export const TASK_TEMPLATES: TaskTemplate[] = [
  {
    id: 'meeting-notes',
    category: 'writing',
    titleKey: 'tpl.meetingNotes.title',
    descriptionKey: 'tpl.meetingNotes.desc',
    promptKey: 'tpl.meetingNotes.prompt',
  },
  {
    id: 'weekly-report',
    category: 'writing',
    titleKey: 'tpl.weeklyReport.title',
    descriptionKey: 'tpl.weeklyReport.desc',
    promptKey: 'tpl.weeklyReport.prompt',
  },
  {
    id: 'workspace-implement',
    category: 'coding',
    titleKey: 'tpl.workspaceImplement.title',
    descriptionKey: 'tpl.workspaceImplement.desc',
    promptKey: 'tpl.workspaceImplement.prompt',
  },
  {
    id: 'workspace-fix-tests',
    category: 'coding',
    titleKey: 'tpl.workspaceFixTests.title',
    descriptionKey: 'tpl.workspaceFixTests.desc',
    promptKey: 'tpl.workspaceFixTests.prompt',
  },
  {
    id: 'workspace-refactor',
    category: 'coding',
    titleKey: 'tpl.workspaceRefactor.title',
    descriptionKey: 'tpl.workspaceRefactor.desc',
    promptKey: 'tpl.workspaceRefactor.prompt',
  },
  {
    id: 'code-review',
    category: 'coding',
    titleKey: 'tpl.codeReview.title',
    descriptionKey: 'tpl.codeReview.desc',
    promptKey: 'tpl.codeReview.prompt',
  },
  {
    id: 'explain-error',
    category: 'coding',
    titleKey: 'tpl.explainError.title',
    descriptionKey: 'tpl.explainError.desc',
    promptKey: 'tpl.explainError.prompt',
  },
  {
    id: 'compare-options',
    category: 'analysis',
    titleKey: 'tpl.compareOptions.title',
    descriptionKey: 'tpl.compareOptions.desc',
    promptKey: 'tpl.compareOptions.prompt',
  },
  {
    id: 'summarize-doc',
    category: 'analysis',
    titleKey: 'tpl.summarizeDoc.title',
    descriptionKey: 'tpl.summarizeDoc.desc',
    promptKey: 'tpl.summarizeDoc.prompt',
  },
  {
    id: 'daily-brief',
    category: 'automation',
    titleKey: 'tpl.dailyBrief.title',
    descriptionKey: 'tpl.dailyBrief.desc',
    promptKey: 'tpl.dailyBrief.prompt',
  },
  {
    id: 'checklist-plan',
    category: 'automation',
    titleKey: 'tpl.checklistPlan.title',
    descriptionKey: 'tpl.checklistPlan.desc',
    promptKey: 'tpl.checklistPlan.prompt',
  },
];
