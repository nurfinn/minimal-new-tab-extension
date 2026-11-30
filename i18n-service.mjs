import { getExtensionApi } from './extension-api.mjs';

export const ENGLISH_FALLBACKS = Object.freeze({
  updateReady: 'Update ready',
  updateNow: 'Update',
  updateLater: 'Later',
  updateBusy: 'Finish editing and wait for saving in all Minimal Tab tabs.',
  updateCheckFailed: 'Could not check open tabs. The update was not applied.',
  updateApplying: 'Applying update…',
  updateRecovery: 'Close all Minimal Tab tabs, then open a new tab to continue.',
  appName: 'Minimal New Tab by nurfinn',
  appShortName: 'Minimal Tab',
  appDescription: 'A minimal new tab with favorite sites, folders, backgrounds, and portable backups.',
  foldersNav: 'Folders',
  actionsNav: 'Actions',
  addSite: 'Add site',
  addSiteShortcut: 'Add site — A',
  createFolder: 'Manage folders',
  createFolderShortcut: 'Manage folders — F',
  settings: 'Settings',
  settingsShortcut: 'Settings — S',
  emptyState: 'Add your first site with the + button.',
  emptyAll: 'No sites yet. Add one with the + button.',
  emptyFolder: 'No sites in “$1” yet. Add one with the + button.',
  addSiteDialog: 'Add site',
  editSiteDialog: 'Edit site',
  close: 'Close',
  titleLabel: 'Name',
  optional: 'optional',
  titlePlaceholder: 'Generated from the address',
  siteTitleTooLong: 'Use 500 characters or fewer.',
  urlLabel: 'Address',
  changeSiteIcon: 'Change site icon',
  chooseSiteIcon: 'Choose an icon',
  useWebsiteFavicon: 'Use website icon',
  chooseEmoji: 'Emoji choices',
  emojiSearchLabel: 'Search emoji',
  emojiSearchPlaceholder: 'Search emoji…',
  emojiCategoriesLabel: 'Emoji categories',
  emojiCategoryAll: 'All emoji',
  emojiCategorySmileys: 'Smileys & emotion',
  emojiCategoryPeople: 'People & body',
  emojiCategoryNature: 'Animals & nature',
  emojiCategoryFood: 'Food & drink',
  emojiCategoryTravel: 'Travel & places',
  emojiCategoryActivities: 'Activities',
  emojiCategoryObjects: 'Objects',
  emojiCategorySymbols: 'Symbols',
  emojiCategoryFlags: 'Flags',
  emojiSearchResults: 'Search results',
  emojiVariants: 'Variants',
  emojiVariantsFor: 'Variants for $1',
  emojiBack: '← Back',
  emojiShowMore: 'Show more',
  emojiLoading: 'Loading emoji…',
  emojiNoResults: 'No emoji found. Try another word.',
  emojiUnavailable: 'These emoji cannot be displayed on this device. Try another category or use the website icon.',
  emojiLoadFailed: 'The full catalog could not be loaded. A small set of emoji is still available.',
  emojiRetry: 'Retry',
  emojiSmile: 'Smile',
  emojiHeart: 'Heart',
  emojiStar: 'Star',
  emojiTarget: 'Target',
  emojiRocket: 'Rocket',
  emojiRainbow: 'Rainbow',
  emojiBriefcase: 'Briefcase',
  emojiLaptop: 'Laptop',
  emojiLightbulb: 'Light bulb',
  emojiCoffee: 'Coffee',
  emojiCart: 'Shopping cart',
  emojiGame: 'Game controller',
  emojiMusic: 'Music',
  emojiCamera: 'Camera',
  emojiAirplane: 'Airplane',
  emojiHome: 'Home',
  emojiGlobe: 'Globe',
  emojiLeaf: 'Leaf',
  emojiFlag: 'UAE flag',
  emojiTechnologist: 'Technologist',
  emojiSparkles: 'Sparkles',
  emojiFire: 'Fire',
  emojiLightning: 'Lightning',
  emojiMoon: 'Moon',
  emojiBrain: 'Brain',
  emojiRobot: 'Robot',
  emojiTools: 'Tools',
  emojiBooks: 'Books',
  emojiMemo: 'Memo',
  emojiCalendar: 'Calendar',
  emojiFolder: 'Folder',
  emojiChart: 'Chart',
  emojiMoney: 'Money',
  emojiSpeech: 'Speech bubble',
  emojiLink: 'Link',
  emojiLock: 'Lock',
  emojiPalette: 'Palette',
  emojiPopcorn: 'Popcorn',
  emojiFootball: 'Football',
  emojiMap: 'Map',
  invalidSiteUrl: 'Enter a valid website address, for example github.com.',
  folderLabel: 'Folder',
  delete: 'Delete',
  confirmDeletion: 'Confirm deletion',
  cancel: 'Cancel',
  add: 'Add',
  save: 'Save',
  foldersDialog: 'Folders',
  done: 'Done',
  showAllFolderLabel: 'Show “All”',
  showAllFolderHelp: 'Hiding it does not delete sites.',
  showAllFolderUnavailable: 'Create a folder first.',
  unfiledFolder: 'Unfiled',
  newFolderLabel: 'New folder',
  folderPlaceholder: 'Work',
  folderNameRequired: 'Enter a folder name.',
  folderNameTooLong: 'Use 200 characters or fewer.',
  folderList: 'Folder list',
  create: 'Create',
  settingsDialog: 'Settings',
  settingsSections: 'Settings sections',
  backgroundTab: 'General',
  backgroundTitle: 'Background',
  changeBackgroundImage: 'Change image',
  backupTab: 'Import and export',
  currentBackground: 'Current background',
  standardImage: 'Standard image',
  customImage: 'Custom image',
  missingLocalBackground: 'Standard image — local background is unavailable',
  imageLabel: 'Image',
  backgroundImageLimits: 'PNG, JPEG, WebP · Up to 3 MB · 4096 px per side',
  backgroundSelectedFile: 'Selected for saving: $1',
  overlayColor: 'Overlay',
  opacity: 'Opacity',
  singleKeyShortcutsLabel: 'Keyboard shortcuts',
  singleKeyShortcutsDescription: 'A: site · F: folder · S: settings',
  reset: 'Reset',
  restoreDefault: 'Use default',
  exportTitle: 'Export',
  exportDescription: 'Save sites, folders, their order, and emoji to a JSON file. The background stays in this browser.',
  exportCompatibility: 'Update Minimal Tab in the other browser before importing. Published versions 1.6 and earlier cannot import this file.',
  downloadFile: 'Download file',
  importTitle: 'Import',
  importDescription: 'Import replaces the current sites and folders. The background settings stay unchanged.',
  chooseJsonFile: 'Choose a JSON file',
  changeJsonFile: 'Change file',
  importCountComparison: 'Now: $1 → after import: $2',
  importCollectionChanged: 'Your collection changed. Check the updated counts before replacing it.',
  importSelectedFile: 'Selected file: $1',
  importPreviewTitle: 'What will be imported',
  backupDate: 'Backup date',
  sitesCount: 'Sites',
  foldersCount: 'Folders',
  cancelImport: 'Cancel import',
  replaceCurrentData: 'Replace current data',
  favoriteFolder: 'Favorites',
  allFolders: 'All',
  noFolder: 'No folder',
  siteFallback: 'Site',
  deleteSiteConfirm: 'Delete “$1”?',
  deleteFolderConfirm: 'Delete folder “$1”? Its sites will stay in the general list.',
  drag: 'Drag',
  dragFolder: 'Drag folder $1',
  reorderFolder: 'Reorder folder $1. Use the Up and Down arrow keys.',
  newFolderName: 'New name for folder $1',
  saveFolderName: 'Save the name of folder $1',
  cancelFolderRename: 'Cancel renaming folder $1',
  renameFolder: 'Rename folder $1',
  deleteFolder: 'Delete folder $1',
  dragSite: 'Drag $1',
  reorderSite: 'Reorder $1. Use the Left and Right arrow keys.',
  itemMoved: 'Moved $1 to position $2 of $3.',
  edit: 'Edit',
  editSite: 'Edit $1',
  exportSuccess: 'Settings file saved.',
  exportError: 'Could not prepare the settings file.',
  backupTooLargeDetailed: 'The file is too large. Choose a settings file up to 1 MB.',
  fileReadError: 'Could not read the selected file.',
  importSaveError: 'Could not save the imported data. Current settings were not changed.',
  importSuccess: 'Sites and folders imported. The current background was preserved.',
  importFileTooLarge: 'The file is too large.',
  unsupportedBackup: 'This settings file version is not supported.',
  invalidBackupData: 'The data in this file is damaged or incomplete.',
  invalidBackupJson: 'The selected file is not a valid settings JSON file.',
  storageReadWarning: 'Could not read synchronized settings.',
  storageSaveWarning: 'Could not save synchronized settings.',
  folderSelectionCapacityWarning: 'This folder is open, but there isn’t enough sync space to remember your choice.',
  storageCapacityWarning: 'Not enough sync space for this change and future edits. Export a backup, then try a smaller collection.',
  backgroundImageError: 'Choose a valid image up to 3 MB and 4096 px per side.',
  backgroundInvalidType: 'Choose an image file.',
  backgroundTooLarge: 'The image must be 3 MB or smaller.',
  backgroundDimensionsTooLarge: 'The image must be no larger than 4096 px per side.',
  backgroundDecodeFailed: 'This image could not be opened.',
  backgroundSaveFailed: 'Could not save these settings. Try again.',
});

export function createTranslator({ getMessage = defaultGetMessage, fallbacks = ENGLISH_FALLBACKS } = {}) {
  return (id, substitutions = []) => {
    const values = Array.isArray(substitutions) ? substitutions : [substitutions];
    let localized = '';
    try {
      localized = getMessage?.(id, values) || '';
    } catch {
      localized = '';
    }
    return localized || formatFallback(fallbacks[id], values) || id;
  };
}

export function localizeDocument(root, translate, locale = 'en') {
  root.documentElement.lang = normalizeUiLocale(locale);
  root.querySelectorAll('[data-i18n]').forEach((element) => {
    element.textContent = translate(element.dataset.i18n);
  });
  for (const [selector, datasetKey, attribute] of [
    ['[data-i18n-title]', 'i18nTitle', 'title'],
    ['[data-i18n-aria-label]', 'i18nAriaLabel', 'aria-label'],
    ['[data-i18n-placeholder]', 'i18nPlaceholder', 'placeholder'],
  ]) {
    root.querySelectorAll(selector).forEach((element) => {
      element.setAttribute(attribute, translate(element.dataset[datasetKey]));
    });
  }
}

export function getUiLocale(getMessage = defaultGetMessage) {
  try {
    return normalizeUiLocale(getMessage?.('@@ui_locale'));
  } catch {
    return 'en';
  }
}

export function normalizeUiLocale(locale) {
  const candidate = String(locale || 'en').trim().replaceAll('_', '-');
  try {
    return Intl.getCanonicalLocales(candidate)[0] || 'en';
  } catch {
    return 'en';
  }
}

function defaultGetMessage(id, substitutions) {
  return getExtensionApi()?.i18n?.getMessage?.(id, substitutions) || '';
}

function formatFallback(template, substitutions) {
  if (!template) return '';
  return substitutions.reduce(
    (value, substitution, index) => value.replaceAll(`$${index + 1}`, String(substitution)),
    template,
  );
}
