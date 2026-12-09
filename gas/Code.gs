/**
 * 雲巔畫坊 (AI Painting Studio) — Phase 1 全量同步、私人圖庫與資料庫引擎
 */

var DEFAULT_SOURCE_FOLDER_ID = '1SHvXvsEcAbkJMiRILBINTLefRu1_f08p';
var PRIVATE_IMAGE_FOLDER_NAME = '雲巔畫坊_Images_Private';

var WORKS_HEADERS = [
  'docId', 'num', 'fileName', 'title', 'isGallery', 'createdAt', 'updatedAt',
  'docUrl', 'hasDualPrompts', 'modifiedPrompt', 'originalPrompt', 'docTags',
  'geminiImgId', 'chatgptImgId', 'imageCount', 'winnerModel',
  'islandId', 'islandTags', 'islandViews', 'islandLikes',
  'whyAnalysis', 'glossaryJson', 'aiBlocksJson', 'aiDiffNote',
  'aiKeywordsJson', 'aiAnalyzedAt', 'syncedAt', 'publicWhyAnalysis'
];

var GLOSSARY_HEADERS = [
  'termKey', 'termZh', 'termEn', 'category', 'explanation', 'count', 'exampleDocIdsJson'
];

var CONFIG_HEADERS = ['key', 'value'];

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function getAccessMode_() {
  var saved = PropertiesService.getScriptProperties().getProperty('ACCESS_MODE');
  return saved || DEFAULT_ACCESS_MODE;
}

function extractToken_(e, bodyObj) {
  var paramToken = (e && e.parameter && e.parameter.token) ? String(e.parameter.token) : '';
  var bodyToken = (bodyObj && bodyObj.token) ? String(bodyObj.token) : '';
  return paramToken || bodyToken;
}

function isAdminAuthorized_(e, bodyObj) {
  return extractToken_(e, bodyObj) === STUDIO_ACCESS_TOKEN;
}

function isReadAuthorized_(e, bodyObj) {
  if (getAccessMode_() === 'private') {
    return isAdminAuthorized_(e, bodyObj);
  }
  return true;
}

function isPublicGalleryImage_(fileId) {
  if (!fileId) return false;
  var sheets = ensureSheets_();
  var rawWorks = readSheetAsObjects_(sheets.worksSheet, WORKS_HEADERS);
  for (var i = 0; i < rawWorks.length; i++) {
    var w = rawWorks[i];
    var isGal = Boolean(w.isGallery === true || String(w.isGallery).toUpperCase() === 'TRUE');
    if (!isGal) continue;
    if (String(w.geminiImgId || '') === fileId || String(w.chatgptImgId || '') === fileId) {
      return true;
    }
  }
  return false;
}

function getAiPaintingFolder_() {
  var props = PropertiesService.getScriptProperties();
  var savedId = props.getProperty('SOURCE_FOLDER_ID') || DEFAULT_SOURCE_FOLDER_ID;
  if (savedId) {
    try {
      var byId = DriveApp.getFolderById(savedId);
      if (byId && !byId.isTrashed()) {
        props.setProperty('SOURCE_FOLDER_ID', byId.getId());
        return {
          folder: byId,
          folderId: byId.getId(),
          folderName: byId.getName(),
          folderCount: 1
        };
      }
    } catch (err) {
      // Fallback to name search
    }
  }

  var rootId = DriveApp.getRootFolder().getId();
  var iter = DriveApp.getFoldersByName(AI_PAINTING_FOLDER_NAME);
  var candidates = [];
  while (iter.hasNext()) {
    var f = iter.next();
    var docCount = 0;
    var docIter = f.getFilesByType(MimeType.GOOGLE_DOCS);
    while (docIter.hasNext()) {
      docIter.next();
      docCount++;
    }
    var isInRoot = false;
    var parents = f.getParents();
    while (parents.hasNext()) {
      if (parents.next().getId() === rootId) {
        isInRoot = true;
        break;
      }
    }
    candidates.push({ folder: f, id: f.getId(), name: f.getName(), docCount: docCount, isInRoot: isInRoot });
  }
  if (candidates.length === 0) {
    throw new Error('找不到名為 "' + AI_PAINTING_FOLDER_NAME + '" 的 Google Drive 資料夾');
  }
  candidates.sort(function (a, b) {
    if (b.docCount !== a.docCount) return b.docCount - a.docCount;
    if (a.isInRoot !== b.isInRoot) return a.isInRoot ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
  var primary = candidates[0];
  props.setProperty('SOURCE_FOLDER_ID', primary.id);
  return {
    folder: primary.folder,
    folderId: primary.id,
    folderName: primary.name,
    folderCount: candidates.length
  };
}

function getOrCreateImageFolder_() {
  var props = PropertiesService.getScriptProperties();
  var savedId = props.getProperty('IMAGE_FOLDER_ID');
  if (savedId) {
    try {
      var existing = DriveApp.getFolderById(savedId);
      if (existing && !existing.isTrashed()) {
        return existing;
      }
    } catch (err) {
      // Recreate or search
    }
  }

  var root = DriveApp.getRootFolder();
  var iter = root.getFoldersByName(PRIVATE_IMAGE_FOLDER_NAME);
  var folder = null;
  if (iter.hasNext()) {
    folder = iter.next();
  } else {
    folder = root.createFolder(PRIVATE_IMAGE_FOLDER_NAME);
  }
  props.setProperty('IMAGE_FOLDER_ID', folder.getId());
  return folder;
}

function extFromContentType_(contentType) {
  var ct = String(contentType || '').toLowerCase();
  if (ct.indexOf('jpeg') !== -1 || ct.indexOf('jpg') !== -1) return '.jpg';
  if (ct.indexOf('webp') !== -1) return '.webp';
  if (ct.indexOf('gif') !== -1) return '.gif';
  return '.png';
}

function saveImageIdempotent_(folder, fileName, blob, overwrite) {
  var iter = folder.getFilesByName(fileName);
  if (overwrite) {
    while (iter.hasNext()) {
      iter.next().setTrashed(true);
    }
  } else if (iter.hasNext()) {
    return iter.next().getId();
  }
  var copyBlob = blob.copyBlob().setName(fileName);
  var created = folder.createFile(copyBlob);
  return created.getId();
}

function parseFileName_(name) {
  var clean = String(name || '').trim();
  var match = clean.match(/^(\d+)\s*(?:[\(（]\s*([Vv])\s*[\)）])?\s*(.*)$/);
  if (!match) {
    return {
      num: null,
      numRaw: '',
      isGallery: /[\(（]\s*[Vv]\s*[\)）]/.test(clean),
      title: clean
    };
  }
  return {
    num: parseInt(match[1], 10),
    numRaw: match[1],
    isGallery: Boolean(match[2]),
    title: (match[3] || '').trim()
  };
}

function listAllDocsSorted_() {
  var folderInfo = getAiPaintingFolder_();
  var files = folderInfo.folder.getFilesByType(MimeType.GOOGLE_DOCS);
  var docs = [];

  while (files.hasNext()) {
    var file = files.next();
    var fileName = file.getName();
    var parsed = parseFileName_(fileName);
    docs.push({
      docId: file.getId(),
      fileName: fileName,
      num: parsed.num,
      numRaw: parsed.numRaw,
      isGallery: parsed.isGallery,
      title: parsed.title,
      createdAt: file.getDateCreated().toISOString(),
      updatedAt: file.getLastUpdated().toISOString(),
      url: file.getUrl()
    });
  }

  docs.sort(function (a, b) {
    var aHasNum = a.num !== null && !isNaN(a.num);
    var bHasNum = b.num !== null && !isNaN(b.num);
    if (aHasNum && bHasNum && a.num !== b.num) {
      return a.num - b.num;
    }
    if (aHasNum !== bHasNum) {
      return aHasNum ? -1 : 1;
    }
    return a.fileName.localeCompare(b.fileName);
  });

  return {
    folderInfo: {
      folderName: folderInfo.folderName,
      folderId: folderInfo.folderId,
      folderCount: folderInfo.folderCount
    },
    docs: docs
  };
}

function collectElementTokens_(el, elIndex, tokens) {
  var elType = String(el.getType());
  if (elType === 'TABLE') {
    var table = el.asTable();
    for (var r = 0; r < table.getNumRows(); r++) {
      var row = table.getRow(r);
      for (var c = 0; c < row.getNumCells(); c++) {
        var cell = row.getCell(c);
        for (var k = 0; k < cell.getNumChildren(); k++) {
          collectElementTokens_(cell.getChild(k), elIndex, tokens);
        }
      }
    }
    return;
  }

  if (typeof el.getNumChildren === 'function') {
    var count = el.getNumChildren();
    for (var j = 0; j < count; j++) {
      var child = el.getChild(j);
      var childType = String(child.getType());
      if (childType === 'TEXT') {
        var rawText = child.asText().getText() || '';
        var lines = rawText.split(/[\r\n]+/);
        for (var l = 0; l < lines.length; l++) {
          var t = lines[l].trim();
          if (t) {
            tokens.push({
              kind: 'text',
              text: t,
              elementIndex: elIndex,
              elementType: elType,
              isListItem: elType === 'LIST_ITEM'
            });
          }
        }
      } else if (childType === 'INLINE_IMAGE') {
        var img = child.asInlineImage();
        tokens.push({
          kind: 'image',
          blob: img.getBlob(),
          width: img.getWidth(),
          height: img.getHeight(),
          elementIndex: elIndex
        });
      } else {
        collectElementTokens_(child, elIndex, tokens);
      }
    }
  } else if (typeof el.getText === 'function') {
    var fallbackText = (el.getText() || '').trim();
    if (fallbackText) {
      var fLines = fallbackText.split(/[\r\n]+/);
      for (var fl = 0; fl < fLines.length; fl++) {
        var ft = fLines[fl].trim();
        if (ft) {
          tokens.push({
            kind: 'text',
            text: ft,
            elementIndex: elIndex,
            elementType: elType,
            isListItem: elType === 'LIST_ITEM'
          });
        }
      }
    }
  }

  if (typeof el.getPositionedImages === 'function') {
    try {
      var posImgs = el.getPositionedImages();
      for (var p = 0; p < posImgs.length; p++) {
        tokens.push({
          kind: 'image',
          blob: posImgs[p].getBlob(),
          width: posImgs[p].getWidth(),
          height: posImgs[p].getHeight(),
          elementIndex: elIndex
        });
      }
    } catch (e) {
      // Ignore unsupported positioned images
    }
  }
}

function stripOuterQuotes_(text) {
  var s = String(text || '').trim();
  if ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
      (s.charAt(0) === '「' && s.charAt(s.length - 1) === '」') ||
      (s.charAt(0) === '“' && s.charAt(s.length - 1) === '”')) {
    return s.slice(1, -1).trim();
  }
  if (s.charAt(0) === '"' && s.indexOf('"', 1) === -1) {
    return s.slice(1).trim();
  }
  return s;
}

function parseGlossaryLine_(line) {
  var clean = String(line || '').replace(/^[•\-\*·▪▫●]+\s*/, '').trim();
  if (!clean) return null;
  var m = clean.match(/^([^：:]{1,80})[：:]\s*(.+)$/);
  if (!m) return null;
  var termRaw = m[1].replace(/\*\*/g, '').trim();
  var explanation = m[2].replace(/\*\*/g, '').trim();
  var enMatch = termRaw.match(/^(.*?)\s*[\(（]\s*([A-Za-z0-9][^\)）]{1,80})\s*[\)）]\s*$/);
  var termZh = termRaw;
  var termEn = '';
  if (enMatch) {
    var left = enMatch[1].trim();
    var right = enMatch[2].trim();
    if (/^[A-Za-z0-9\s\-\/]+$/.test(left) && /[\u4e00-\u9fff]/.test(right)) {
      termEn = left;
      termZh = right;
    } else {
      termZh = left || termRaw;
      termEn = right;
    }
  } else if (/^[A-Za-z0-9\s\-\/&\.]+$/.test(termRaw)) {
    termEn = termRaw;
  }
  return {
    termRaw: termRaw,
    termZh: termZh,
    termEn: termEn,
    explanation: explanation
  };
}

function groupLinesByElement_(lineObjs) {
  var groups = [];
  var lastEl = -999;
  for (var i = 0; i < lineObjs.length; i++) {
    var item = lineObjs[i];
    if (groups.length === 0 || item.elementIndex !== lastEl) {
      groups.push(item.text);
      lastEl = item.elementIndex;
    } else {
      groups[groups.length - 1] += '\n' + item.text;
    }
  }
  return groups;
}

function parsePaintingDoc_(docId, meta, imageFolder, saveImages, overwriteImages) {
  var doc = DocumentApp.openById(docId);
  var body = doc.getBody();
  var numChildren = body.getNumChildren();

  var tokens = [];
  for (var i = 0; i < numChildren; i++) {
    collectElementTokens_(body.getChild(i), i, tokens);
  }

  var pendingModel = '';
  var geminiBlob = null;
  var chatgptBlob = null;
  var unlabeledBlobs = [];
  var totalImageCount = 0;
  var textLines = [];

  for (var t = 0; t < tokens.length; t++) {
    var tok = tokens[t];
    if (tok.kind === 'text') {
      var txt = tok.text;
      var gm = txt.match(/^[\(（]\s*Gemini\s*[\)）]\s*(.*)$/i);
      if (gm) {
        pendingModel = 'gemini';
        var restG = (gm[1] || '').trim();
        if (restG) {
          textLines.push({ text: restG, elementIndex: tok.elementIndex, isListItem: tok.isListItem });
        }
        continue;
      }
      var cm = txt.match(/^[\(（]\s*ChatGPT\s*[\)）]\s*(.*)$/i);
      if (cm) {
        pendingModel = 'chatgpt';
        var restC = (cm[1] || '').trim();
        if (restC) {
          textLines.push({ text: restC, elementIndex: tok.elementIndex, isListItem: tok.isListItem });
        }
        continue;
      }
      textLines.push({ text: txt, elementIndex: tok.elementIndex, isListItem: tok.isListItem });
    } else if (tok.kind === 'image') {
      totalImageCount++;
      if (pendingModel === 'gemini') {
        if (!geminiBlob) geminiBlob = tok.blob;
        pendingModel = '';
      } else if (pendingModel === 'chatgpt') {
        if (!chatgptBlob) chatgptBlob = tok.blob;
        pendingModel = '';
      } else {
        unlabeledBlobs.push(tok.blob);
      }
    }
  }

  if (unlabeledBlobs.length > 0) {
    if (!geminiBlob && !chatgptBlob) {
      geminiBlob = unlabeledBlobs[0];
      if (unlabeledBlobs.length > 1) {
        chatgptBlob = unlabeledBlobs[1];
      }
    } else if (!geminiBlob) {
      geminiBlob = unlabeledBlobs[0];
    } else if (!chatgptBlob) {
      chatgptBlob = unlabeledBlobs[0];
    }
  }

  var geminiImgId = '';
  var chatgptImgId = '';
  if (saveImages && imageFolder) {
    if (geminiBlob) {
      var gExt = extFromContentType_(geminiBlob.getContentType());
      geminiImgId = saveImageIdempotent_(imageFolder, docId + '_gemini' + gExt, geminiBlob, Boolean(overwriteImages));
    }
    if (chatgptBlob) {
      var cExt = extFromContentType_(chatgptBlob.getContentType());
      chatgptImgId = saveImageIdempotent_(imageFolder, docId + '_chatgpt' + cExt, chatgptBlob, Boolean(overwriteImages));
    }
  }

  // Title completion from first line if needed
  var resolvedTitle = meta.title || '';
  var startIdx = 0;
  if (textLines.length > 0) {
    var firstLine = textLines[0].text;
    var headerMatch = firstLine.match(/^0*(\d+)\s*(?:[\(（]\s*[Vv]\s*[\)）])?\s*(.*)$/);
    if ((meta.num !== null && headerMatch && parseInt(headerMatch[1], 10) === meta.num) ||
        firstLine === meta.fileName) {
      if (!resolvedTitle && headerMatch && headerMatch[2]) {
        resolvedTitle = headerMatch[2].trim();
      }
      startIdx = 1;
    }
  }
  if (!resolvedTitle) {
    resolvedTitle = meta.fileName;
  }

  var docTagsArr = [];
  var beforeArtLines = [];
  var afterArtLines = [];
  var whyLines = [];
  var glossaryLines = [];

  var sawArtHeader = false;
  var section = 'prompts'; // 'prompts' | 'afterArt' | 'why' | 'glossary'

  for (var idx = startIdx; idx < textLines.length; idx++) {
    var lineObj = textLines[idx];
    var line = lineObj.text;

    if (/^🎨/.test(line) || /^(?:建議)?指令\s*[\(（].*[\)）]\s*$/.test(line)) {
      sawArtHeader = true;
      if (section === 'prompts') {
        section = 'afterArt';
      }
      continue;
    }
    if (/^💡/.test(line) || /為什麼這樣下指令/.test(line)) {
      section = 'why';
      continue;
    }
    if (/對特殊修飾詞的簡要說明/.test(line) || /特殊修飾詞簡要說明/.test(line) || /^📝\s*特殊修飾詞/.test(line)) {
      section = 'glossary';
      continue;
    }

    // Pure hashtag line
    if (/^(?:#[^\s#]+\s*)+$/.test(line)) {
      var tags = line.match(/#[^\s#]+/g) || [];
      for (var tg = 0; tg < tags.length; tg++) {
        if (docTagsArr.indexOf(tags[tg]) === -1) {
          docTagsArr.push(tags[tg]);
        }
      }
      continue;
    }

    if (section === 'prompts') {
      beforeArtLines.push(lineObj);
    } else if (section === 'afterArt') {
      afterArtLines.push(lineObj);
    } else if (section === 'why') {
      whyLines.push(line);
    } else if (section === 'glossary') {
      glossaryLines.push(line);
    }
  }

  var beforeGroups = groupLinesByElement_(beforeArtLines);
  var afterGroups = groupLinesByElement_(afterArtLines);

  var modifiedPrompt = '';
  var originalPrompt = '';
  var hasDualPrompts = false;

  if (beforeGroups.length > 0 && afterGroups.length > 0) {
    modifiedPrompt = stripOuterQuotes_(beforeGroups.join('\n\n'));
    originalPrompt = stripOuterQuotes_(afterGroups.join('\n\n'));
    hasDualPrompts = Boolean(modifiedPrompt && originalPrompt);
  } else if (afterGroups.length > 0) {
    if (afterGroups.length >= 2 && (/^["「“]/.test(afterGroups[1]) || (afterGroups[0].length >= 40 && afterGroups[1].length >= 40))) {
      modifiedPrompt = stripOuterQuotes_(afterGroups[0]);
      originalPrompt = stripOuterQuotes_(afterGroups.slice(1).join('\n\n'));
      hasDualPrompts = Boolean(modifiedPrompt && originalPrompt);
    } else {
      modifiedPrompt = stripOuterQuotes_(afterGroups.join('\n\n'));
    }
  } else if (beforeGroups.length > 0) {
    if (beforeGroups.length >= 2 && (/^["「“]/.test(beforeGroups[1]) || (beforeGroups[0].length >= 40 && beforeGroups[1].length >= 40))) {
      modifiedPrompt = stripOuterQuotes_(beforeGroups[0]);
      originalPrompt = stripOuterQuotes_(beforeGroups.slice(1).join('\n\n'));
      hasDualPrompts = Boolean(modifiedPrompt && originalPrompt);
    } else {
      modifiedPrompt = stripOuterQuotes_(beforeGroups.join('\n\n'));
    }
  }

  var glossaryItems = [];
  for (var g = 0; g < glossaryLines.length; g++) {
    var parsedG = parseGlossaryLine_(glossaryLines[g]);
    if (parsedG) {
      glossaryItems.push(parsedG);
    }
  }

  return {
    docId: docId,
    num: meta.num !== null ? meta.num : '',
    fileName: meta.fileName,
    title: resolvedTitle,
    isGallery: Boolean(meta.isGallery),
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    docUrl: meta.url,
    hasDualPrompts: hasDualPrompts,
    modifiedPrompt: modifiedPrompt,
    originalPrompt: originalPrompt,
    docTags: docTagsArr.join(' '),
    geminiImgId: geminiImgId,
    chatgptImgId: chatgptImgId,
    imageCount: totalImageCount,
    whyAnalysis: whyLines.join('\n'),
    glossaryJson: JSON.stringify(glossaryItems),
    sawArtHeader: sawArtHeader
  };
}

function getOrCreateSheetWithHeaders_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  } else {
    var currentHeaders = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
    var mismatch = false;
    for (var i = 0; i < headers.length; i++) {
      if (currentHeaders[i] !== headers[i]) {
        mismatch = true;
        break;
      }
    }
    if (mismatch) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    }
  }
  return sheet;
}

function ensureSheets_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var worksSheet = getOrCreateSheetWithHeaders_(ss, 'Works', WORKS_HEADERS);
  var glossarySheet = getOrCreateSheetWithHeaders_(ss, 'Glossary', GLOSSARY_HEADERS);
  var configSheet = getOrCreateSheetWithHeaders_(ss, 'Config', CONFIG_HEADERS);

  var defaultSheet = ss.getSheetByName('工作表1') || ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1 && defaultSheet.getLastRow() === 0) {
    try {
      ss.deleteSheet(defaultSheet);
    } catch (e) {
      // Keep if cannot delete
    }
  }

  return {
    ss: ss,
    worksSheet: worksSheet,
    glossarySheet: glossarySheet,
    configSheet: configSheet
  };
}

function readSheetAsObjects_(sheet, headers) {
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var out = [];
  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    if (!row[0]) continue;
    var obj = {};
    for (var c = 0; c < headers.length; c++) {
      obj[headers[c]] = row[c];
    }
    out.push(obj);
  }
  return out;
}

function upsertConfigKey_(configSheet, key, value) {
  var lastRow = configSheet.getLastRow();
  if (lastRow > 1) {
    var rows = configSheet.getRange(2, 1, lastRow - 1, 2).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][0]) === String(key)) {
        configSheet.getRange(i + 2, 2).setValue(value);
        return;
      }
    }
  }
  configSheet.appendRow([key, value]);
}

function pruneOrphanWorks_(worksSheet, activeDocs) {
  if (!activeDocs || activeDocs.length === 0) return 0;
  var lastRow = worksSheet.getLastRow();
  if (lastRow <= 1) return 0;

  var activeSet = {};
  for (var i = 0; i < activeDocs.length; i++) {
    activeSet[String(activeDocs[i].docId || '')] = true;
  }

  var allRows = worksSheet.getRange(2, 1, lastRow - 1, WORKS_HEADERS.length).getValues();
  var keptRows = [];
  var nonEmptyCount = 0;
  for (var r = 0; r < allRows.length; r++) {
    var docId = String(allRows[r][0] || '');
    if (!docId) continue;
    nonEmptyCount++;
    if (activeSet[docId]) {
      keptRows.push(allRows[r]);
    }
  }

  var removedCount = nonEmptyCount - keptRows.length;
  if (removedCount > 0) {
    if (keptRows.length > 0) {
      worksSheet.getRange(2, 1, keptRows.length, WORKS_HEADERS.length).setValues(keptRows);
    }
    var trailingCount = allRows.length - keptRows.length;
    if (trailingCount > 0) {
      worksSheet.getRange(2 + keptRows.length, 1, trailingCount, WORKS_HEADERS.length).clearContent();
    }
  }
  return removedCount;
}

function syncBatch_(start, limit, force) {
  var sheets = ensureSheets_();
  var worksSheet = sheets.worksSheet;
  var imageFolder = getOrCreateImageFolder_();
  var listRes = listAllDocsSorted_();
  var docs = listRes.docs;
  var total = docs.length;

  upsertConfigKey_(sheets.configSheet, 'ACCESS_MODE', getAccessMode_());
  upsertConfigKey_(sheets.configSheet, 'SOURCE_FOLDER_ID', listRes.folderInfo.folderId);
  upsertConfigKey_(sheets.configSheet, 'IMAGE_FOLDER_ID', imageFolder.getId());

  // Build existing row index map by docId
  var existingMap = {};
  var lastRow = worksSheet.getLastRow();
  if (lastRow > 1) {
    var idAndUpd = worksSheet.getRange(2, 1, lastRow - 1, WORKS_HEADERS.length).getValues();
    for (var r = 0; r < idAndUpd.length; r++) {
      var id = String(idAndUpd[r][0] || '');
      if (id) {
        existingMap[id] = {
          rowNumber: r + 2,
          rowValues: idAndUpd[r]
        };
      }
    }
  }

  var end = Math.min(start + limit, total);
  var processed = 0;
  var skipped = 0;
  var failed = [];
  var nowIso = new Date().toISOString();

  for (var i = start; i < end; i++) {
    var meta = docs[i];
    var existing = existingMap[meta.docId];
    if (!force && existing && String(existing.rowValues[6]) === String(meta.updatedAt)) {
      skipped++;
      continue;
    }

    try {
      var parsed = parsePaintingDoc_(meta.docId, meta, imageFolder, true, Boolean(existing || force));
      var prev = existing ? existing.rowValues : null;
      var rowOut = [
        parsed.docId,
        parsed.num,
        parsed.fileName,
        parsed.title,
        parsed.isGallery,
        parsed.createdAt,
        parsed.updatedAt,
        parsed.docUrl,
        parsed.hasDualPrompts,
        parsed.modifiedPrompt,
        parsed.originalPrompt,
        parsed.docTags,
        parsed.geminiImgId,
        parsed.chatgptImgId,
        parsed.imageCount,
        prev ? prev[15] : '', // winnerModel
        prev ? prev[16] : '', // islandId
        prev ? prev[17] : '', // islandTags
        prev ? prev[18] : '', // islandViews
        prev ? prev[19] : '', // islandLikes
        parsed.whyAnalysis,
        parsed.glossaryJson,
        prev ? prev[22] : '', // aiBlocksJson
        prev ? prev[23] : '', // aiDiffNote
        prev ? prev[24] : '', // aiKeywordsJson
        prev ? prev[25] : '', // aiAnalyzedAt
        nowIso,
        (prev && String(prev[9] || '') === String(parsed.modifiedPrompt || '')) ? (prev[27] || '') : ''
      ];

      if (existing) {
        worksSheet.getRange(existing.rowNumber, 1, 1, WORKS_HEADERS.length).setValues([rowOut]);
      } else {
        worksSheet.appendRow(rowOut);
      }
      processed++;
    } catch (err) {
      failed.push({
        docId: meta.docId,
        fileName: meta.fileName,
        error: err && err.message ? err.message : String(err)
      });
    }
  }

  var done = end >= total;
  var removedCount = 0;
  if (done) {
    removedCount = pruneOrphanWorks_(worksSheet, docs);
    upsertConfigKey_(sheets.configSheet, 'LAST_SYNC_AT', nowIso);
    upsertConfigKey_(sheets.configSheet, 'TOTAL_WORKS', total);
  }

  return {
    ok: true,
    start: start,
    limit: limit,
    processed: processed,
    skipped: skipped,
    removedCount: removedCount,
    failedCount: failed.length,
    failed: failed,
    nextStart: end,
    total: total,
    done: done,
    imageFolderId: imageFolder.getId()
  };
}

function getAllWorksPayload_() {
  var sheets = ensureSheets_();
  var mode = getAccessMode_();
  var rawWorks = readSheetAsObjects_(sheets.worksSheet, WORKS_HEADERS);
  var works = [];

  for (var i = 0; i < rawWorks.length; i++) {
    var w = rawWorks[i];
    if (mode === 'gallery_only' && !w.isGallery) {
      continue;
    }
    if (mode === 'gallery_only') {
      w.originalPrompt = '';
      w.aiDiffNote = '';
      w.docUrl = '';
    }
    works.push(w);
  }

  works.sort(function (a, b) {
    var an = Number(a.num);
    var bn = Number(b.num);
    var aValid = a.num !== '' && !isNaN(an);
    var bValid = b.num !== '' && !isNaN(bn);
    if (aValid && bValid && an !== bn) return an - bn;
    if (aValid !== bValid) return aValid ? -1 : 1;
    return String(a.fileName).localeCompare(String(b.fileName));
  });

  var glossary = readSheetAsObjects_(sheets.glossarySheet, GLOSSARY_HEADERS);
  var configRows = readSheetAsObjects_(sheets.configSheet, CONFIG_HEADERS);
  var config = {};
  for (var c = 0; c < configRows.length; c++) {
    config[configRows[c].key] = configRows[c].value;
  }

  return {
    ok: true,
    mode: mode,
    total: works.length,
    works: works,
    glossary: glossary,
    config: config
  };
}

function fetchThumbDataUrl_(fileId, sz) {
  var size = parseInt(sz, 10) || 800;
  if (size < 100) size = 100;
  if (size > 1600) size = 1600;

  var thumbUrl = 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(fileId) + '&sz=w' + size;
  var resp = UrlFetchApp.fetch(thumbUrl, {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });

  var blob = null;
  if (resp.getResponseCode() === 200) {
    var candidate = resp.getBlob();
    var ct = String(candidate.getContentType() || '').toLowerCase();
    if (ct.indexOf('image/') === 0) {
      blob = candidate;
    }
  }

  if (!blob) {
    blob = DriveApp.getFileById(fileId).getBlob();
  }

  var finalCt = blob.getContentType() || 'image/jpeg';
  var bytes = blob.getBytes();
  var b64 = Utilities.base64Encode(bytes);
  return {
    ok: true,
    fileId: fileId,
    contentType: finalCt,
    bytes: bytes.length,
    dataUrl: 'data:' + finalCt + ';base64,' + b64
  };
}

function saveEnrichmentBatch_(items) {
  var sheets = ensureSheets_();
  var sheet = sheets.worksSheet;
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return { ok: false, error: 'Works sheet is empty' };
  }

  var allRows = sheet.getRange(2, 1, lastRow - 1, WORKS_HEADERS.length).getValues();
  var rowIndexById = {};
  for (var r = 0; r < allRows.length; r++) {
    var id = String(allRows[r][0] || '');
    if (id) rowIndexById[id] = r;
  }

  var updated = 0;
  var missing = 0;
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    var idx = rowIndexById[String(item.docId || '')];
    if (idx === undefined) {
      missing++;
      continue;
    }
    var row = allRows[idx];
    if (item.winnerModel !== undefined) row[15] = item.winnerModel;
    if (item.islandId !== undefined) row[16] = item.islandId;
    if (item.islandTags !== undefined) row[17] = item.islandTags;
    if (item.islandViews !== undefined) row[18] = item.islandViews;
    if (item.islandLikes !== undefined) row[19] = item.islandLikes;
    if (item.aiBlocksJson !== undefined) row[22] = item.aiBlocksJson;
    if (item.aiDiffNote !== undefined) row[23] = item.aiDiffNote;
    if (item.aiKeywordsJson !== undefined) row[24] = item.aiKeywordsJson;
    if (item.aiAnalyzedAt !== undefined) row[25] = item.aiAnalyzedAt;
    if (item.publicWhyAnalysis !== undefined) row[27] = item.publicWhyAnalysis;
    updated++;
  }

  sheet.getRange(2, 1, allRows.length, WORKS_HEADERS.length).setValues(allRows);
  clearPublicLearningCache_();
  return { ok: true, updated: updated, missing: missing };
}

function saveGlossary_(items) {
  var sheets = ensureSheets_();
  var sheet = sheets.glossarySheet;
  var lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, GLOSSARY_HEADERS.length).clearContent();
  }
  if (!items || items.length === 0) {
    clearPublicLearningCache_();
    return { ok: true, saved: 0 };
  }
  var rows = items.map(function (it) {
    return [
      it.termKey || '',
      it.termZh || '',
      it.termEn || '',
      it.category || '',
      it.explanation || '',
      it.count || 0,
      it.exampleDocIdsJson || '[]'
    ];
  });
  sheet.getRange(2, 1, rows.length, GLOSSARY_HEADERS.length).setValues(rows);
  clearPublicLearningCache_();
  return { ok: true, saved: rows.length };
}

// ==========================================================================
// 公開唯讀脫敏資料庫端點（供「雲巔咒語學院」PWA 使用，絕不外洩私人原稿與密鑰）
// ==========================================================================

var PUBLIC_LEARNING_CACHE_PREFIX = 'PUBLIC_LEARNING_DB_V1_';
var PUBLIC_LEARNING_CACHE_TTL = 600;
var PUBLIC_LEARNING_CHUNK_SIZE = 75000;

function clearPublicLearningCache_() {
  try {
    var cache = CacheService.getScriptCache();
    var metaRaw = cache.get(PUBLIC_LEARNING_CACHE_PREFIX + 'META');
    var keys = [PUBLIC_LEARNING_CACHE_PREFIX + 'META'];
    if (metaRaw) {
      var meta = JSON.parse(metaRaw);
      var n = Number(meta && meta.chunks) || 0;
      for (var i = 0; i < n; i++) {
        keys.push(PUBLIC_LEARNING_CACHE_PREFIX + i);
      }
    }
    cache.removeAll(keys);
  } catch (err) {
    // Ignore cache cleanup errors
  }
}

function safeJsonParseArray_(raw) {
  if (!raw) return [];
  if (Object.prototype.toString.call(raw) === '[object Array]') return raw;
  try {
    var parsed = JSON.parse(String(raw));
    return Object.prototype.toString.call(parsed) === '[object Array]' ? parsed : [];
  } catch (err) {
    return [];
  }
}

function getPublicLearningDbPayload_() {
  var sheets = ensureSheets_();
  var rawWorks = readSheetAsObjects_(sheets.worksSheet, WORKS_HEADERS);
  var docIdToIslandId = {};
  var works = [];

  var overallRates = { total: 0, gemini: 0, chatgpt: 0, both: 0 };
  var byStyleRates = {};

  for (var i = 0; i < rawWorks.length; i++) {
    var w = rawWorks[i];
    var isGal = Boolean(w.isGallery === true || String(w.isGallery).toUpperCase() === 'TRUE');
    var islandId = String(w.islandId || '').trim();
    if (!isGal || !islandId) continue;

    var rawDocId = String(w.docId || '').trim();
    if (rawDocId) {
      docIdToIslandId[rawDocId] = islandId;
    }

    var blocks = safeJsonParseArray_(w.aiBlocksJson).map(function (b) {
      return {
        category: String((b && b.category) || ''),
        label: String((b && b.label) || ''),
        enTerm: String((b && b.enTerm) || ''),
        snippet: String((b && b.snippet) || '')
      };
    }).filter(function (b) {
      return Boolean(b.label);
    });

    var workTerms = safeJsonParseArray_(w.glossaryJson).map(function (t) {
      return {
        termZh: String((t && t.termZh) || ''),
        termEn: String((t && t.termEn) || ''),
        explanation: String((t && t.explanation) || '')
      };
    }).filter(function (t) {
      return Boolean(t.termZh || t.termEn);
    });

    var winner = String(w.winnerModel || '').trim().toLowerCase();
    if (winner === 'gemini' || winner === 'chatgpt' || winner === 'both') {
      overallRates.total++;
      overallRates[winner]++;
      for (var bi = 0; bi < blocks.length; bi++) {
        if (blocks[bi].category !== 'style') continue;
        var stLabel = blocks[bi].label;
        if (!byStyleRates[stLabel]) {
          byStyleRates[stLabel] = { total: 0, gemini: 0, chatgpt: 0, both: 0 };
        }
        byStyleRates[stLabel].total++;
        byStyleRates[stLabel][winner]++;
      }
    }

    works.push({
      id: islandId,
      num: (w.num !== '' && !isNaN(Number(w.num))) ? Number(w.num) : null,
      title: String(w.title || '').trim(),
      islandId: islandId,
      modifiedPrompt: String(w.modifiedPrompt || '').trim(),
      whyAnalysis: String(w.publicWhyAnalysis || w.whyAnalysis || '').trim(),
      docTags: String(w.docTags || '').trim(),
      islandTags: String(w.islandTags || '').trim(),
      winnerModel: winner || 'unknown',
      blocks: blocks,
      workTerms: workTerms,
      updatedAt: String(w.updatedAt || '')
    });
  }

  works.sort(function (a, b) {
    var aValid = a.num !== null && !isNaN(a.num);
    var bValid = b.num !== null && !isNaN(b.num);
    if (aValid && bValid && a.num !== b.num) return b.num - a.num;
    if (aValid !== bValid) return aValid ? -1 : 1;
    return String(a.title).localeCompare(String(b.title));
  });

  var rawGlossary = readSheetAsObjects_(sheets.glossarySheet, GLOSSARY_HEADERS);
  var glossary = [];
  for (var g = 0; g < rawGlossary.length; g++) {
    var item = rawGlossary[g];
    var docIds = safeJsonParseArray_(item.exampleDocIdsJson);
    var exampleIds = [];
    var seenEx = {};
    for (var d = 0; d < docIds.length; d++) {
      var mapped = docIdToIslandId[String(docIds[d] || '').trim()];
      if (mapped && !seenEx[mapped]) {
        seenEx[mapped] = true;
        exampleIds.push(mapped);
      }
    }
    glossary.push({
      termKey: String(item.termKey || '').trim(),
      termZh: String(item.termZh || '').trim(),
      termEn: String(item.termEn || '').trim(),
      category: String(item.category || '').trim(),
      explanation: String(item.explanation || '').trim(),
      count: Number(item.count) || exampleIds.length || 0,
      exampleIds: exampleIds
    });
  }

  return {
    ok: true,
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    stats: {
      totalPublicWorks: works.length,
      totalGlossaryTerms: glossary.length,
      modelWinRates: {
        overall: overallRates,
        byStyle: byStyleRates
      }
    },
    works: works,
    glossary: glossary
  };
}

function getPublicLearningDbCached_() {
  var cache = CacheService.getScriptCache();
  try {
    var metaRaw = cache.get(PUBLIC_LEARNING_CACHE_PREFIX + 'META');
    if (metaRaw) {
      var meta = JSON.parse(metaRaw);
      var n = Number(meta && meta.chunks) || 0;
      if (n > 0) {
        var keys = [];
        for (var i = 0; i < n; i++) {
          keys.push(PUBLIC_LEARNING_CACHE_PREFIX + i);
        }
        var partMap = cache.getAll(keys);
        var parts = [];
        var okAll = true;
        for (var j = 0; j < n; j++) {
          var chunk = partMap[PUBLIC_LEARNING_CACHE_PREFIX + j];
          if (!chunk) {
            okAll = false;
            break;
          }
          parts.push(chunk);
        }
        if (okAll) {
          return JSON.parse(parts.join(''));
        }
      }
    }
  } catch (err) {
    // Fallback to fresh generation
  }

  var payload = getPublicLearningDbPayload_();
  try {
    var serialized = JSON.stringify(payload);
    var totalLen = serialized.length;
    var numChunks = Math.ceil(totalLen / PUBLIC_LEARNING_CHUNK_SIZE);
    var toPut = {};
    for (var c = 0; c < numChunks; c++) {
      var start = c * PUBLIC_LEARNING_CHUNK_SIZE;
      toPut[PUBLIC_LEARNING_CACHE_PREFIX + c] = serialized.substring(start, start + PUBLIC_LEARNING_CHUNK_SIZE);
    }
    toPut[PUBLIC_LEARNING_CACHE_PREFIX + 'META'] = JSON.stringify({ chunks: numChunks, generatedAt: payload.generatedAt });
    cache.putAll(toPut, PUBLIC_LEARNING_CACHE_TTL);
  } catch (err2) {
    // Ignore cache write limit errors and still return fresh payload
  }
  return payload;
}

// ==========================================================================
// 雲端純 GAS 自動分析引擎（免開本機電腦，支援一鍵同步與每週一排程）
// ==========================================================================

var LIVE_ISLAND_GAS_URL = 'https://script.google.com/macros/s/AKfycbxAt2_Sp1QsY-ajrnSA0_uyWXaYG2gdN2fJO55ktGbexB60Suj_RA9Q4V1Qj0Iih279FA/exec?action=getPortfolio';
var REMOTE_ISLAND_DATA_URL = 'https://famidoc.github.io/my-ai-works/data.json';

var BLOCK_RULES_ = [
  ['style', '透明水彩', 'Transparent Watercolor', /透明水彩|Watercolor|水彩畫|淡彩/i],
  ['style', '濕式水彩', 'Wet-on-wet Watercolor', /濕式水彩|濕畫法|Wet-on-wet/i],
  ['style', '鋼筆淡彩', 'Ink & Wash / Pen Watercolor', /鋼筆淡彩|鋼筆速寫|鋼筆線條|鋼筆素描/i],
  ['style', '水墨寫意', 'Chinese Ink Wash', /水墨畫|水墨山水|現代水墨|寫意墨線|潑墨/i],
  ['style', '厚塗油畫', 'Impasto Oil Painting', /厚塗法?(?:油畫)?|刮刀油畫|Impasto|油畫質感|油畫筆觸/i],
  ['style', '抽象表現', 'Abstract Expressionism', /抽象表現主義|現代抽象|數位抽象/i],
  ['style', '微縮立體模型', 'Miniature Diorama', /微縮立體|微縮攝影|微縮模型|微縮地景|Miniature|Diorama/i],
  ['style', '超現實奇幻', 'Surreal Fantasy', /超現實|Surreal|奇幻概念|奇幻風景|破框而出|撕裂捲曲/i],
  ['style', '3D 童話黏土', '3D Fairytale / Claymation', /3D\s*童話|黏土定格|3D\s*角色雕塑|繪本美學|童書水彩/i],
  ['style', '極簡主義', 'Minimalism', /極簡主義|極簡風格|極簡水彩|Minimalism/i],
  ['style', '電影寫實攝影', 'Cinematic Photography', /寫實攝影|電影級寫實|街頭攝影|紀實攝影|棚拍/i],
  ['style', '紙藝立體書', 'Papercraft / Pop-up', /紙雕|剪紙|立體書|摺紙|Papercraft/i],
  ['lighting', '冷暖色溫對比', 'Warm vs. Cool Contrast', /冷暖(?:雙)?色溫|冷暖對比|冷調.*暖|暖.*冷調/i],
  ['lighting', '明暗對照法', 'Chiaroscuro', /明暗對照|Chiaroscuro|高對比明暗|戲劇性.*側/i],
  ['lighting', '黃金逆光晨曦', 'Golden Backlight / Dawn', /逆光|背光|晨曦|夕陽|落日|黃金時刻|金黃光芒/i],
  ['lighting', '柔和漫射光', 'Soft Diffused Light', /漫射光|散射光|光線柔和|柔和.*光|自然光/i],
  ['lighting', '發光光斑散景', 'Bokeh & Glowing Particles', /光斑|散景|微光|光點|發光|螢光|Bokeh/i],
  ['lighting', '水面倒影波光', 'Water Reflection', /倒影|鏡面.*水|波光粼粼|鏡面水灘/i],
  ['lighting', '體積光丁達爾', 'Volumetric / Tyndall Light', /體積光|丁達爾|光束|透出暖黃燈光/i],
  ['composition', '極簡大量留白', 'Negative Space', /大量留白|極簡留白|邊緣留白|負空間|Negative\s*Space/i],
  ['composition', '框架式構圖', 'Framing Composition', /框架式構圖|門戶|畫框內/i],
  ['composition', '低角度仰視', 'Low-Angle Shot', /仰視|仰拍|低視角|仰角/i],
  ['composition', '微距淺景深', 'Macro & Shallow DOF', /淺景深|景深極淺|極淺(?:的)?景深|微距|Macro|Shallow\s*DOF|背景虛化|(?:電影|強烈|微距)景深|景深效果/i],
  ['composition', '主體特寫構圖', 'Close-up Shot', /極致特寫|極特寫|特寫|Close-up/i],
  ['composition', '視覺錯位破框', 'Forced Perspective / 4th Wall', /視覺錯位|裸眼\s*3D|打破第四面牆|破框/i],
  ['composition', '廣角全景', 'Wide-Angle View', /廣角|全景|俯視/i],
  ['palette', '靛藍與金黃撞色', 'Indigo & Gold', /靛藍|靛青.*金|深青藍.*琥珀金|深鈷藍/i],
  ['palette', '低飽和粉彩色調', 'Pastel / Low Saturation', /低飽和|粉彩色調|暖灰|淡赭石|莫蘭迪/i],
  ['palette', '黑白局部抽色', 'Selective Color', /局部抽色|黑白.*點綴|灰冷色調.*紅/i],
  ['palette', '高飽和鮮豔色彩', 'Vibrant High Saturation', /高飽和|鮮艷|鮮豔|多彩/i],
  ['texture', '濕畫法暈染', 'Wet-on-wet Bleeding', /濕畫法|自然暈染|邊緣.*暈染|墨色暈染/i],
  ['texture', '潑墨飛白灑點', 'Ink Splatter / Dry Brush', /潑墨|飛白|飛濺|灑點|顏料滴痕/i],
  ['texture', '粗糙水彩/宣紙肌理', 'Cold-Press / Xuan Paper', /水彩紙|宣紙紋理|粗紋|冷壓/i],
  ['texture', '刮刀厚塗肌理', 'Palette Knife Impasto', /刮刀|畫刀|調色刀|立體肌理|垂直拉絲|滴落效果|油彩堆疊|雕塑般.*油彩|厚重.*筆觸/i],
  ['texture', 'Octane / UE5 3D 渲染', 'Octane Render / UE5', /Octane|辛烷值渲染|Unreal\s*Engine|虛幻引擎/i],
  ['texture', '流體力學飛濺', 'Fluid Dynamics', /流體|液態顏料|飛濺微粒/i]
];

var GLOSSARY_STOPWORDS_ = {
  '背景': true, '細節': true, '特徵': true, '主體': true, '風格': true,
  '光影': true, '色彩': true, '構圖': true, '解析': true, '關鍵詞': true,
  '特殊參數建議': true, '長寬比': true, '權重': true, '解析度': true,
  '對比': true, '質感': true, '氛圍': true, '建議': true,
  '環境與載體': true, '風格與技法': true, '光影與色彩': true,
  '關於主體': true, '關於風格': true, '關於光影': true
};

var GLOSSARY_CAT_RULES_ = [
  ['進階渲染', /Octane|Unreal|UE5|8k|渲染|Render|CGI|3D/i],
  ['光影氛圍', /光|影|逆光|明暗|Chiaroscuro|Rembrandt|散景|Bokeh|色溫|暖光|冷調/i],
  ['構圖鏡頭', /構圖|留白|視角|仰|俯|特寫|廣角|景深|錯位|Perspective|第四面牆|框架|比例|ar/i],
  ['色彩情緒', /色調|飽和|撞色|粉彩|抽色|靛|金黃|對比/i],
  ['質感技法', /紙|暈染|濕畫|潑墨|飛白|刮刀|厚塗|拉絲|滴落|筆觸|排線|肌理|流體|撕裂/i]
];

function normTitle_(s) {
  return String(s || '')
    .trim()
    .replace(/[【】\[\]\(\)（）\s\-—_·,，\.。!！\?？:：'"「」『』]+/g, '')
    .toLowerCase();
}

function charBigrams_(s) {
  var clean = String(s || '').replace(/\s+/g, '');
  var set = {};
  if (clean.length < 2) {
    if (clean) set[clean] = true;
    return set;
  }
  for (var i = 0; i < clean.length - 1; i++) {
    set[clean.slice(i, i + 2)] = true;
  }
  return set;
}

function jaccardMap_(a, b) {
  var keysA = Object.keys(a);
  var keysB = Object.keys(b);
  if (keysA.length === 0 || keysB.length === 0) return 0;
  var inter = 0;
  for (var i = 0; i < keysA.length; i++) {
    if (b[keysA[i]]) inter++;
  }
  return inter / (keysA.length + keysB.length - inter);
}

function fetchIslandImages_() {
  var data = null;
  try {
    var resp = UrlFetchApp.fetch(LIVE_ISLAND_GAS_URL, { muteHttpExceptions: true });
    if (resp.getResponseCode() === 200) {
      var parsed = JSON.parse(resp.getContentText());
      if (parsed && parsed.status === 'success' && Array.isArray(parsed.data)) {
        data = parsed.data;
      }
    }
  } catch (e) {
    // Fallback to static JSON
  }

  if (!data) {
    try {
      var resp2 = UrlFetchApp.fetch(REMOTE_ISLAND_DATA_URL, { muteHttpExceptions: true });
      if (resp2.getResponseCode() === 200) {
        var parsed2 = JSON.parse(resp2.getContentText());
        if (Array.isArray(parsed2)) data = parsed2;
      }
    } catch (e2) {
      return null;
    }
  }

  if (!data) return null;
  return data.filter(function (x) { return x && x.type === 'image'; });
}

function matchIslandImages_(works, islandImgs) {
  var byTitle = {};
  for (var i = 0; i < islandImgs.length; i++) {
    var img = islandImgs[i];
    var nt = normTitle_(img.title);
    if (!byTitle[nt]) byTitle[nt] = [];
    byTitle[nt].push(img);
  }

  var usedIds = {};
  var matches = {};

  for (var j = 0; j < works.length; j++) {
    var w = works[j];
    var cands = byTitle[normTitle_(w.title)] || [];
    for (var k = 0; k < cands.length; k++) {
      if (!usedIds[cands[k].id]) {
        usedIds[cands[k].id] = true;
        matches[w.docId] = cands[k];
        break;
      }
    }
  }

  var remainingImgs = islandImgs.filter(function (img) { return !usedIds[img.id]; });
  var imgGrams = {};
  for (var r = 0; r < remainingImgs.length; r++) {
    imgGrams[remainingImgs[r].id] = charBigrams_(String(remainingImgs[r].desc || '').slice(0, 240));
  }

  for (var m = 0; m < works.length; m++) {
    var wk = works[m];
    if (matches[wk.docId]) continue;
    var pt = String(wk.modifiedPrompt || wk.originalPrompt || '').slice(0, 240);
    if (pt.length < 20) continue;
    var wg = charBigrams_(pt);
    var bestImg = null;
    var bestScore = 0;
    for (var n = 0; n < remainingImgs.length; n++) {
      var cand = remainingImgs[n];
      if (usedIds[cand.id]) continue;
      var score = jaccardMap_(wg, imgGrams[cand.id]);
      if (score > bestScore) {
        bestScore = score;
        bestImg = cand;
      }
    }
    if (bestImg && bestScore >= 0.38) {
      usedIds[bestImg.id] = true;
      matches[wk.docId] = bestImg;
    }
  }

  return matches;
}

function detectWinnerModel_(work, islandItem) {
  if (islandItem) {
    var tags = String(islandItem.tag || '').toLowerCase();
    var hasG = /nanobanana|gemini/.test(tags);
    var hasC = /chatgpt/.test(tags);
    if (hasG && hasC) return 'both';
    if (hasG) return 'gemini';
    if (hasC) return 'chatgpt';
  }
  var isGal = Boolean(work.isGallery === true || String(work.isGallery).toUpperCase() === 'TRUE');
  if (!isGal) return 'none';
  var hasGImg = Boolean(work.geminiImgId);
  var hasCImg = Boolean(work.chatgptImgId);
  if (hasGImg && !hasCImg) return 'gemini';
  if (hasCImg && !hasGImg) return 'chatgpt';
  return 'unknown';
}

function splitClauses_(text) {
  return String(text || '')
    .split(/[，。；\n]+/)
    .map(function (p) { return p.trim(); })
    .filter(function (p) { return Boolean(p); });
}

function extractAspectRatioFromText_(text) {
  var normalized = String(text || '').replace(/：/g, ':');
  if (!normalized.trim()) return null;

  var arMatch = normalized.match(/(?:--?ar[\s:]*|\bar[\s:]+|長[寛寬]比(?:為|設定為)?\s*|畫幅(?:比例)?(?:為|設定為)?\s*|構圖\s*)(\d+\s*:\s*\d+)/i);
  if (!arMatch) {
    arMatch = normalized.match(/(?:^|[^\d])(\d+\s*:\s*\d+)\s*(?:直式|橫式|直幅|橫幅|方形|正方形|超寬|寬幅|電影)?(?:構圖|畫幅|比例)/);
  }
  if (!arMatch) {
    arMatch = normalized.match(/(?:^|[^\d])(1:1|2:3|3:2|3:4|4:3|4:5|5:4|9:16|16:9|21:9|16:10|10:16|1:2|2:1)(?!\d)/);
  }
  if (arMatch) {
    var ar = arMatch[1].replace(/\s+/g, '');
    return { ar: ar, snippet: '--ar ' + ar };
  }
  if (/正方形/.test(normalized)) {
    return { ar: '1:1', snippet: '1:1 正方形構圖' };
  }
  return null;
}

function extractBlocks_(work) {
  var mod = String(work.modifiedPrompt || '');
  var orig = String(work.originalPrompt || '');
  var why = String(work.whyAnalysis || '');
  var combined = mod.trim() ? mod : orig;
  var clauses = splitClauses_(combined);

  var blocks = [];
  var seen = {};
  for (var i = 0; i < BLOCK_RULES_.length; i++) {
    var rule = BLOCK_RULES_[i];
    if (rule[3].test(combined) && !seen[rule[1]]) {
      seen[rule[1]] = true;
      var snippet = rule[1];
      for (var c = 0; c < clauses.length; c++) {
        if (rule[3].test(clauses[c])) {
          snippet = clauses[c].slice(0, 60);
          break;
        }
      }
      blocks.push({
        category: rule[0],
        label: rule[1],
        enTerm: rule[2],
        snippet: snippet
      });
    }
  }

  var arSources = [mod, orig, why];
  var arResult = null;
  for (var sIdx = 0; sIdx < arSources.length; sIdx++) {
    arResult = extractAspectRatioFromText_(arSources[sIdx]);
    if (arResult) break;
  }
  if (arResult) {
    blocks.push({ category: 'aspectRatio', label: '畫幅 ' + arResult.ar, enTerm: '--ar ' + arResult.ar, snippet: arResult.snippet });
  }

  return blocks;
}

function computeDiffNote_(work, blocks) {
  var mod = String(work.modifiedPrompt || '').trim();
  var orig = String(work.originalPrompt || '').trim();
  var why = String(work.whyAnalysis || '').trim();
  var hasDual = Boolean(work.hasDualPrompts === true || String(work.hasDualPrompts).toUpperCase() === 'TRUE');

  if (!hasDual || !orig) {
    var labels = blocks.slice(0, 4).map(function (b) { return b.label; });
    if (why) {
      var first = why.split('\n')[0].replace(/^[•\-\*·\s]+/, '').trim();
      if (first.length > 95) first = first.slice(0, 92) + '...';
      return '單版定稿｜核心技法：' + (labels.length ? labels.join('、') : '直接生成') + '（' + first + '）';
    }
    return '單版定稿｜核心技法：' + (labels.length ? labels.join('、') : '單段 Prompt 直接完成');
  }

  var origClauses = splitClauses_(orig);
  var modClauses = splitClauses_(mod);
  var origGrams = origClauses.map(function (c) { return { text: c, grams: charBigrams_(c) }; });
  var modGrams = modClauses.map(function (c) { return { text: c, grams: charBigrams_(c) }; });

  var kept = [];
  var added = [];
  for (var m = 0; m < modGrams.length; m++) {
    var bestM = 0;
    for (var o = 0; o < origGrams.length; o++) {
      var sim = jaccardMap_(modGrams[m].grams, origGrams[o].grams);
      if (sim > bestM) bestM = sim;
    }
    if (bestM >= 0.48) kept.push(modGrams[m].text);
    else added.push(modGrams[m].text);
  }

  var removed = [];
  for (var o2 = 0; o2 < origGrams.length; o2++) {
    var bestO = 0;
    for (var m2 = 0; m2 < modGrams.length; m2++) {
      var sim2 = jaccardMap_(origGrams[o2].grams, modGrams[m2].grams);
      if (sim2 > bestO) bestO = sim2;
    }
    if (bestO < 0.48) removed.push(origGrams[o2].text);
  }

  function shortJoin(items, limit, maxLen) {
    var out = [];
    for (var i = 0; i < Math.min(items.length, limit); i++) {
      var cl = items[i].replace(/^["'「“]+|["'」”]+$/g, '');
      if (cl.length > maxLen) cl = cl.slice(0, maxLen) + '…';
      out.push('「' + cl + '」');
    }
    return out.join('、');
  }

  var parts = [];
  if (kept.length) parts.push('保留' + shortJoin(kept, 1, 22) + '基調');
  if (removed.length && added.length) parts.push('將原版' + shortJoin(removed, 2, 22) + '改寫為' + shortJoin(added, 2, 24));
  else if (added.length) parts.push('新增' + shortJoin(added, 2, 26));
  else if (removed.length) parts.push('精簡移除' + shortJoin(removed, 2, 22));
  else parts.push('微調措辭與畫面細節描述');

  return parts.join('；');
}

function classifyGlossaryTerm_(zh, en, expl) {
  var text = zh + ' ' + en + ' ' + expl;
  for (var i = 0; i < GLOSSARY_CAT_RULES_.length; i++) {
    if (GLOSSARY_CAT_RULES_[i][1].test(text)) {
      return GLOSSARY_CAT_RULES_[i][0];
    }
  }
  return '畫風媒材';
}

function appendUniqueAliases_(entry, enStr) {
  var clean = String(enStr || '').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  var low = clean.toLowerCase();
  if (!entry.enAliasSet[low]) {
    entry.enAliasSet[low] = true;
    entry.termEnList.push(clean);
  }
}

function buildGlossary_(works) {
  var rawEntries = [];
  for (var i = 0; i < works.length; i++) {
    var w = works[i];
    var docId = w.docId;
    var items = [];
    try {
      items = JSON.parse(w.glossaryJson || '[]');
    } catch (e) {
      items = [];
    }
    for (var j = 0; j < items.length; j++) {
      var it = items[j];
      var zh = String(it.termZh || '').replace(/\s+/g, ' ').trim();
      var en = String(it.termEn || '').replace(/\s+/g, ' ').trim();
      var expl = String(it.explanation || '').replace(/\s+/g, ' ').trim();
      var zhClean = zh.replace(/[\(（].*?[\)）]/g, '').replace(/\s+/g, '').trim();
      if (!zh && !en) continue;
      if (/^[\d\s:\-\.]+$/.test(zhClean || en)) continue;
      if (GLOSSARY_STOPWORDS_[zhClean]) continue;
      if (expl.length < 6) continue;
      rawEntries.push({ docId: docId, zh: zh, en: en, expl: expl, zhClean: zhClean });
    }
  }

  var merged = {};
  var zhToGroup = {};
  var enToGroup = {};
  var nextGroupId = 1;

  for (var r = 0; r < rawEntries.length; r++) {
    var ent = rawEntries[r];
    var hasZh = /[\u4e00-\u9fff]/.test(ent.zhClean) && ent.zhClean.length >= 2;
    var zhKey = hasZh ? ent.zhClean.toLowerCase() : ent.zhClean.toLowerCase().replace(/[^\w\u4e00-\u9fff]+/g, '');
    var enSlug = ent.en ? ent.en.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') : '';
    if ((!zhKey && !enSlug) || (/^\d+$/.test(zhKey) && !enSlug)) continue;

    var groupKey = '';
    if (zhKey && zhToGroup[zhKey]) {
      groupKey = zhToGroup[zhKey];
    } else if (enSlug && enToGroup[enSlug]) {
      groupKey = enToGroup[enSlug];
    } else {
      groupKey = 'g_' + (nextGroupId++);
      merged[groupKey] = {
        termZh: ent.zh || ent.en,
        zhClean: ent.zhClean,
        termEnList: [],
        enAliasSet: {},
        category: classifyGlossaryTerm_(ent.zh, ent.en, ent.expl),
        explanation: ent.expl,
        docIds: [],
        docIdSet: {}
      };
    }

    if (zhKey && !zhToGroup[zhKey]) zhToGroup[zhKey] = groupKey;
    if (enSlug && !enToGroup[enSlug]) enToGroup[enSlug] = groupKey;

    var grp = merged[groupKey];
    if (ent.expl.length > grp.explanation.length) {
      grp.explanation = ent.expl;
    }
    if (ent.zh && ent.zh.length < grp.termZh.length && /[\u4e00-\u9fff]/.test(ent.zh)) {
      grp.termZh = ent.zh;
    }
    appendUniqueAliases_(grp, ent.en);

    if (!grp.docIdSet[ent.docId]) {
      grp.docIdSet[ent.docId] = true;
      grp.docIds.push(ent.docId);
    }
  }

  var keys = Object.keys(merged);
  var usedTermKeys = {};
  for (var k = 0; k < keys.length; k++) {
    var entry = merged[keys[k]];
    var baseKey = '';
    if (entry.termEnList.length > 0) {
      baseKey = entry.termEnList[0].toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    }
    if (!baseKey) {
      baseKey = (entry.zhClean || entry.termZh).toLowerCase().replace(/[^\w\u4e00-\u9fff]+/g, '');
    }
    if (!baseKey) baseKey = 'term_' + (k + 1);
    var uniqueKey = baseKey;
    var suffix = 2;
    while (usedTermKeys[uniqueKey]) {
      uniqueKey = baseKey + '_' + suffix;
      suffix++;
    }
    usedTermKeys[uniqueKey] = true;
    entry.termKey = uniqueKey;
    entry.termEn = entry.termEnList.slice(0, 3).join(' / ');

    var zhCore = entry.termZh.replace(/[\(（].*?[\)）]/g, '').trim();
    if (GLOSSARY_STOPWORDS_[zhCore.replace(/\s+/g, '')]) continue;

    var enRegexes = [];
    for (var ea = 0; ea < entry.termEnList.length; ea++) {
      var alias = entry.termEnList[ea];
      if (alias && alias.length >= 4) {
        enRegexes.push(new RegExp('\\b' + alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i'));
      }
    }

    for (var wIdx = 0; wIdx < works.length; wIdx++) {
      var wk = works[wIdx];
      if (entry.docIdSet[wk.docId]) continue;
      var hay = String(wk.modifiedPrompt || '') + '\n' + String(wk.publicWhyAnalysis || wk.whyAnalysis || '');
      var hit = false;
      if (zhCore && zhCore.length >= 3 && hay.indexOf(zhCore) !== -1) {
        hit = true;
      } else {
        for (var rxIdx = 0; rxIdx < enRegexes.length; rxIdx++) {
          if (enRegexes[rxIdx].test(hay)) {
            hit = true;
            break;
          }
        }
      }
      if (hit) {
        entry.docIdSet[wk.docId] = true;
        entry.docIds.push(wk.docId);
      }
    }
  }

  var rows = keys.map(function (ky) {
    var eObj = merged[ky];
    return {
      termKey: eObj.termKey,
      termZh: eObj.termZh,
      termEn: eObj.termEn,
      category: eObj.category,
      explanation: eObj.explanation,
      count: eObj.docIds.length,
      exampleDocIdsJson: JSON.stringify(eObj.docIds)
    };
  });

  rows.sort(function (a, b) {
    if (b.count !== a.count) return b.count - a.count;
    return String(a.termZh).localeCompare(String(b.termZh));
  });
  return rows;
}

function runCloudIncrementalSync_(maxNewPerCall, reanalyze) {
  var limit = parseInt(maxNewPerCall, 10) || 10;
  if (limit < 1) limit = 1;
  if (limit > 25) limit = 25;
  var forceReanalyze = Boolean(reanalyze);

  var sheets = ensureSheets_();
  var worksSheet = sheets.worksSheet;
  var imageFolder = getOrCreateImageFolder_();
  var listRes = listAllDocsSorted_();
  var docs = listRes.docs;

  upsertConfigKey_(sheets.configSheet, 'ACCESS_MODE', getAccessMode_());
  upsertConfigKey_(sheets.configSheet, 'SOURCE_FOLDER_ID', listRes.folderInfo.folderId);
  upsertConfigKey_(sheets.configSheet, 'IMAGE_FOLDER_ID', imageFolder.getId());

  var existingMap = {};
  var lastRow = worksSheet.getLastRow();
  if (lastRow > 1) {
    var rawRows = worksSheet.getRange(2, 1, lastRow - 1, WORKS_HEADERS.length).getValues();
    for (var r = 0; r < rawRows.length; r++) {
      var id = String(rawRows[r][0] || '');
      if (id) {
        existingMap[id] = { rowNumber: r + 2, rowValues: rawRows[r] };
      }
    }
  }

  var pendingDocs = [];
  for (var i = 0; i < docs.length; i++) {
    var meta = docs[i];
    var ex = existingMap[meta.docId];
    if (!ex || String(ex.rowValues[6]) !== String(meta.updatedAt)) {
      pendingDocs.push(meta);
    }
  }

  var toProcess = pendingDocs.slice(0, limit);
  var processed = 0;
  var failed = [];
  var newTitles = [];
  var touchedIds = {};
  var nowIso = new Date().toISOString();

  for (var p = 0; p < toProcess.length; p++) {
    var dMeta = toProcess[p];
    var prevObj = existingMap[dMeta.docId];
    try {
      var parsed = parsePaintingDoc_(dMeta.docId, dMeta, imageFolder, true, Boolean(prevObj));
      var prev = prevObj ? prevObj.rowValues : null;
      var rowOut = [
        parsed.docId,
        parsed.num,
        parsed.fileName,
        parsed.title,
        parsed.isGallery,
        parsed.createdAt,
        parsed.updatedAt,
        parsed.docUrl,
        parsed.hasDualPrompts,
        parsed.modifiedPrompt,
        parsed.originalPrompt,
        parsed.docTags,
        parsed.geminiImgId,
        parsed.chatgptImgId,
        parsed.imageCount,
        prev ? prev[15] : '',
        prev ? prev[16] : '',
        prev ? prev[17] : '',
        prev ? prev[18] : '',
        prev ? prev[19] : '',
        parsed.whyAnalysis,
        parsed.glossaryJson,
        prev ? prev[22] : '',
        prev ? prev[23] : '',
        prev ? prev[24] : '',
        prev ? prev[25] : '',
        nowIso,
        (prev && String(prev[9] || '') === String(parsed.modifiedPrompt || '')) ? (prev[27] || '') : ''
      ];
      if (prevObj) {
        worksSheet.getRange(prevObj.rowNumber, 1, 1, WORKS_HEADERS.length).setValues([rowOut]);
      } else {
        worksSheet.appendRow(rowOut);
      }
      touchedIds[dMeta.docId] = true;
      newTitles.push(parsed.title);
      processed++;
    } catch (err) {
      failed.push({
        docId: dMeta.docId,
        fileName: dMeta.fileName,
        error: err && err.message ? err.message : String(err)
      });
    }
  }

  var remaining = Math.max(0, pendingDocs.length - toProcess.length);
  var glossaryCount = 0;
  var islandMatched = 0;
  var removedCount = 0;

  if (remaining === 0) {
    removedCount = pruneOrphanWorks_(worksSheet, docs);
    var allObjs = readSheetAsObjects_(worksSheet, WORKS_HEADERS);
    var islandImgs = fetchIslandImages_();
    var matches = islandImgs ? matchIslandImages_(allObjs, islandImgs) : null;

    var finalLastRow = worksSheet.getLastRow();
    if (finalLastRow > 1) {
      var allGrid = worksSheet.getRange(2, 1, finalLastRow - 1, WORKS_HEADERS.length).getValues();
      for (var rowIdx = 0; rowIdx < allGrid.length; rowIdx++) {
        var rowArr = allGrid[rowIdx];
        var wDocId = String(rowArr[0] || '');
        if (!wDocId) continue;

        var wObj = {};
        for (var col = 0; col < WORKS_HEADERS.length; col++) {
          wObj[WORKS_HEADERS[col]] = rowArr[col];
        }

        if (matches) {
          var mItem = matches[wDocId] || null;
          if (mItem) islandMatched++;
          wObj.winnerModel = detectWinnerModel_(wObj, mItem);
          wObj.islandId = mItem ? mItem.id : '';
          wObj.islandTags = mItem ? (mItem.tag || '') : '';
          wObj.islandViews = mItem && mItem.viewCount !== undefined ? mItem.viewCount : '';
          wObj.islandLikes = mItem && mItem.likes !== undefined ? mItem.likes : '';
          rowArr[15] = wObj.winnerModel;
          rowArr[16] = wObj.islandId;
          rowArr[17] = wObj.islandTags;
          rowArr[18] = wObj.islandViews;
          rowArr[19] = wObj.islandLikes;
        }

        if (forceReanalyze || touchedIds[wDocId] || !rowArr[22] || !rowArr[23]) {
          var blocks = extractBlocks_(wObj);
          var diffNote = computeDiffNote_(wObj, blocks);
          var keywords = blocks.slice(0, 6).map(function (b) { return b.label; });
          rowArr[22] = JSON.stringify(blocks);
          rowArr[23] = diffNote;
          rowArr[24] = JSON.stringify(keywords);
          rowArr[25] = nowIso;
          wObj.aiBlocksJson = rowArr[22];
          wObj.aiDiffNote = rowArr[23];
          wObj.aiKeywordsJson = rowArr[24];
          wObj.aiAnalyzedAt = rowArr[25];
        }
      }
      worksSheet.getRange(2, 1, allGrid.length, WORKS_HEADERS.length).setValues(allGrid);
    }

    var glossaryRows = buildGlossary_(allObjs);
    saveGlossary_(glossaryRows);
    glossaryCount = glossaryRows.length;

    upsertConfigKey_(sheets.configSheet, 'LAST_SYNC_AT', nowIso);
    upsertConfigKey_(sheets.configSheet, 'LAST_ENRICHED_AT', nowIso);
    upsertConfigKey_(sheets.configSheet, 'TOTAL_WORKS', docs.length);
    upsertConfigKey_(sheets.configSheet, 'GLOSSARY_COUNT', glossaryCount);
    clearPublicLearningCache_();
  }

  return {
    ok: true,
    processed: processed,
    skipped: docs.length - pendingDocs.length,
    removedCount: removedCount,
    failedCount: failed.length,
    failed: failed,
    remaining: remaining,
    totalWorks: docs.length,
    glossaryCount: glossaryCount,
    islandMatched: islandMatched,
    syncedAt: nowIso,
    newTitles: newTitles
  };
}

/**
 * 供 Apps Script「觸發條件」設定每週一自動排程執行的無參數函式
 */
function weeklyMondayAutoSync() {
  var totalProcessed = 0;
  var lastRes = null;
  for (var round = 0; round < 5; round++) {
    lastRes = runCloudIncrementalSync_(10);
    totalProcessed += (lastRes.processed || 0);
    if (lastRes.remaining === 0) break;
  }
  Logger.log('Weekly auto-sync complete: processed=%s, total=%s, remaining=%s',
    totalProcessed, lastRes ? lastRes.totalWorks : 0, lastRes ? lastRes.remaining : 0);
  return lastRes;
}

function authorizeAndTest() {
  var sheets = ensureSheets_();
  var listRes = listAllDocsSorted_();
  var imageFolder = getOrCreateImageFolder_();
  Logger.log('Folder: %s (%s), Docs: %s', listRes.folderInfo.folderName, listRes.folderInfo.folderId, listRes.docs.length);
  Logger.log('Image Folder: %s (%s)', imageFolder.getName(), imageFolder.getId());
  if (listRes.docs.length > 0) {
    var latest = listRes.docs[listRes.docs.length - 1];
    var parsed = parsePaintingDoc_(latest.docId, latest, imageFolder, false);
    Logger.log('Latest doc tested: %s | dual=%s | imgs=%s', parsed.fileName, parsed.hasDualPrompts, parsed.imageCount);
  }
  return {
    ok: true,
    spreadsheetId: sheets.ss.getId(),
    docCount: listRes.docs.length,
    imageFolderId: imageFolder.getId()
  };
}

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : 'ping';

    if (action === 'getPublicLearningDb') {
      return jsonResponse_(getPublicLearningDbCached_());
    }

    var isAdminAction = (action === 'list' || action === 'syncBatch' || action === 'syncNew' || action === 'inspect');

    if (isAdminAction) {
      if (!isAdminAuthorized_(e, null)) {
        return jsonResponse_({ ok: false, error: 'Unauthorized' });
      }
    } else if (!isReadAuthorized_(e, null)) {
      return jsonResponse_({ ok: false, error: 'Unauthorized' });
    }

    if (action === 'ping') {
      var listRes = listAllDocsSorted_();
      var docs = listRes.docs;
      return jsonResponse_({
        ok: true,
        mode: getAccessMode_(),
        folderName: listRes.folderInfo.folderName,
        folderId: listRes.folderInfo.folderId,
        folderCount: listRes.folderInfo.folderCount,
        docCount: docs.length,
        sampleFirst: docs.length > 0 ? docs[0].fileName : null,
        sampleLast: docs.length > 0 ? docs[docs.length - 1].fileName : null
      });
    }

    if (action === 'list') {
      var allRes = listAllDocsSorted_();
      return jsonResponse_({
        ok: true,
        folderInfo: allRes.folderInfo,
        total: allRes.docs.length,
        docs: allRes.docs
      });
    }

    if (action === 'syncBatch') {
      var start = parseInt((e.parameter && e.parameter.start) || '0', 10) || 0;
      var limit = parseInt((e.parameter && e.parameter.limit) || '10', 10) || 10;
      var force = String((e.parameter && e.parameter.force) || '0') === '1';
      return jsonResponse_(syncBatch_(start, limit, force));
    }

    if (action === 'syncNew') {
      var syncLimit = parseInt((e.parameter && e.parameter.limit) || '10', 10) || 10;
      var reanalyze = String((e.parameter && e.parameter.reanalyze) || '0') === '1';
      return jsonResponse_(runCloudIncrementalSync_(syncLimit, reanalyze));
    }

    if (action === 'getAllWorks') {
      return jsonResponse_(getAllWorksPayload_());
    }

    if (action === 'thumb') {
      var fileId = (e.parameter && e.parameter.id) ? String(e.parameter.id) : '';
      if (!fileId) {
        return jsonResponse_({ ok: false, error: 'Missing id parameter' });
      }
      if (getAccessMode_() === 'gallery_only' && !isAdminAuthorized_(e, null) && !isPublicGalleryImage_(fileId)) {
        return jsonResponse_({ ok: false, error: 'Unauthorized' });
      }
      var sz = (e.parameter && e.parameter.sz) ? e.parameter.sz : '800';
      return jsonResponse_(fetchThumbDataUrl_(fileId, sz));
    }

    if (action === 'inspect') {
      var targetId = (e.parameter && e.parameter.id) ? String(e.parameter.id) : '';
      if (!targetId) {
        return jsonResponse_({ ok: false, error: 'Missing id parameter' });
      }
      var listForMeta = listAllDocsSorted_().docs;
      var meta = null;
      for (var m = 0; m < listForMeta.length; m++) {
        if (listForMeta[m].docId === targetId) {
          meta = listForMeta[m];
          break;
        }
      }
      if (!meta) {
        var f = DriveApp.getFileById(targetId);
        meta = parseFileName_(f.getName());
        meta.docId = targetId;
        meta.fileName = f.getName();
        meta.createdAt = f.getDateCreated().toISOString();
        meta.updatedAt = f.getLastUpdated().toISOString();
        meta.url = f.getUrl();
      }
      return jsonResponse_({
        ok: true,
        parsed: parsePaintingDoc_(targetId, meta, null, false)
      });
    }

    return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    }
    if (!isAdminAuthorized_(e, body)) {
      return jsonResponse_({ ok: false, error: 'Unauthorized' });
    }

    var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : String(body.action || '');

    if (action === 'saveEnrichmentBatch') {
      return jsonResponse_(saveEnrichmentBatch_(body.items || []));
    }

    if (action === 'saveGlossary') {
      return jsonResponse_(saveGlossary_(body.items || []));
    }

    if (action === 'setConfig') {
      var sheets = ensureSheets_();
      var updates = body.updates || {};
      var props = PropertiesService.getScriptProperties();
      for (var k in updates) {
        if (Object.prototype.hasOwnProperty.call(updates, k)) {
          var v = String(updates[k]);
          upsertConfigKey_(sheets.configSheet, k, v);
          if (k === 'ACCESS_MODE' || k === 'SOURCE_FOLDER_ID' || k === 'IMAGE_FOLDER_ID') {
            props.setProperty(k, v);
          }
        }
      }
      return jsonResponse_({ ok: true });
    }

    return jsonResponse_({ ok: false, error: 'Unknown POST action: ' + action });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}
