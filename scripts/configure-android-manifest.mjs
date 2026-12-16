import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const manifestPath = resolve('android/app/src/main/AndroidManifest.xml')
const manifest = readFileSync(manifestPath, 'utf8')
const permissions = [
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_MEDIA_AUDIO',
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.INTERNET',
]
const openingTag = manifest.match(/<manifest\b[^>]*>/)

if (!openingTag) {
  throw new Error(`Could not find the manifest root element in ${manifestPath}`)
}

let updated = manifest

const missingPermissions = permissions.filter(
  (permission) => !updated.includes(`android:name="${permission}"`),
)

if (missingPermissions.length > 0) {
  const declarations = missingPermissions
    .map((permission) => `    <uses-permission android:name="${permission}" />`)
    .join('\n')
  const insertionPoint = openingTag.index + openingTag[0].length
  updated =
    updated.slice(0, insertionPoint) + `\n${declarations}` + updated.slice(insertionPoint)
}

const applicationTag = updated.match(/<application\b[^>]*>/)

if (!applicationTag) {
  throw new Error(`Could not find the application element in ${manifestPath}`)
}

const applicationOpeningTag = applicationTag[0]
if (!applicationOpeningTag.includes('android:usesCleartextTraffic="true"')) {
  let patchedApplicationTag = applicationOpeningTag
  if (/android:usesCleartextTraffic="[^"]*"/.test(applicationOpeningTag)) {
    patchedApplicationTag = applicationOpeningTag.replace(
      /android:usesCleartextTraffic="[^"]*"/,
      'android:usesCleartextTraffic="true"',
    )
  } else {
    patchedApplicationTag = applicationOpeningTag.replace(
      /^<application\b/,
      '<application\n        android:usesCleartextTraffic="true"',
    )
  }
  updated =
    updated.slice(0, applicationTag.index) +
    patchedApplicationTag +
    updated.slice(applicationTag.index + applicationOpeningTag.length)
}

if (updated !== manifest) {
  writeFileSync(manifestPath, updated)
}
