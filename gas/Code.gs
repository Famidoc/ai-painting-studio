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
  'aiKeywordsJson', 'aiAnalyzedAt', 'syncedAt'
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

function verifyToken_(e, bodyObj) {
  var mode = getAccessMode_();
  if (mode === 'private') {
    var paramToken = (e && e.parameter && e.parameter.token) ? String(e.parameter.token) : '';
    var bodyToken = (bodyObj && bodyObj.token) ? String(bodyObj.token) : '';
    var token = paramToken || bodyToken;
    if (token !== STUDIO_ACCESS_TOKEN) {
      return false;
    }
  }
  return true;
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

function saveImageIdempotent_(folder, fileName, blob) {
  var iter = folder.getFilesByName(fileName);
  if (iter.hasNext()) {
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

function parsePaintingDoc_(docId, meta, imageFolder, saveImages) {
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
      geminiImgId = saveImageIdempotent_(imageFolder, docId + '_gemini' + gExt, geminiBlob);
    }
    if (chatgptBlob) {
      var cExt = extFromContentType_(chatgptBlob.getContentType());
      chatgptImgId = saveImageIdempotent_(imageFolder, docId + '_chatgpt' + cExt, chatgptBlob);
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
      var parsed = parsePaintingDoc_(meta.docId, meta, imageFolder, true);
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
        nowIso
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
  if (done) {
    upsertConfigKey_(sheets.configSheet, 'LAST_SYNC_AT', nowIso);
    upsertConfigKey_(sheets.configSheet, 'TOTAL_WORKS', total);
  }

  return {
    ok: true,
    start: start,
    limit: limit,
    processed: processed,
    skipped: skipped,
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
    updated++;
  }

  sheet.getRange(2, 1, allRows.length, WORKS_HEADERS.length).setValues(allRows);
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
  return { ok: true, saved: rows.length };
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
    if (!verifyToken_(e, null)) {
      return jsonResponse_({ ok: false, error: 'Unauthorized' });
    }

    var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : 'ping';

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

    if (action === 'getAllWorks') {
      return jsonResponse_(getAllWorksPayload_());
    }

    if (action === 'thumb') {
      var fileId = (e.parameter && e.parameter.id) ? String(e.parameter.id) : '';
      if (!fileId) {
        return jsonResponse_({ ok: false, error: 'Missing id parameter' });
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
      error: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack : ''
    });
  }
}

function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    }
    if (!verifyToken_(e, body)) {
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
      error: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack : ''
    });
  }
}
