'use strict';

const {writeFile} = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

async function prepare(input, filename) {
  if (!input || !filename || !/^[\p{L}\p{N}_-]+\.webp$/u.test(filename)) {
    throw new Error('Usage: node ops/prepare-lawyer-photo.cjs INPUT filename.webp');
  }
  const portrait = await sharp(input)
    .rotate()
    .resize(480, 480, { fit:'cover', position:'attention', withoutEnlargement:true })
    .webp({ quality:85 })
    .toBuffer();
  await writeFile(path.join(__dirname, '..', 'lawyers', filename), portrait, {flag:'wx'});
}

prepare(...process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
