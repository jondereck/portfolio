-- AlterTable: add optional Google Drive folder sync & subfolder exclusion fields to Album
ALTER TABLE "Album"
  ADD COLUMN "driveFolderId" TEXT,
  ADD COLUMN "driveFolderName" TEXT,
  ADD COLUMN "driveUploadFolderId" TEXT,
  ADD COLUMN "driveExcludedFolderIds" JSONB;
