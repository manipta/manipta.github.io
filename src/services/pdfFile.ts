import { Capacitor } from "@capacitor/core";
import { Dialog } from "@capacitor/dialog";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { FileOpener } from "@capacitor-community/file-opener";
import type { jsPDF } from "jspdf";
import { STORAGE_FOLDER_NAME } from "../constants";

export const formatTimestamp = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())];
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad);
  return `${date.join("-")}_${time.join("-")}`;
};

// Characters Android refuses in file names
const cleanName = (name: string) =>
  name.replace(/[\\/:*?"<>|]/g, "-").replace(/^\.+/, "").trim();

const toBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

const fileExists = async (folder: string, fileName: string) => {
  try {
    const { files } = await Filesystem.readdir({
      path: folder,
      directory: Directory.Documents,
    });
    return files.some((file) => file.name === fileName);
  } catch {
    return false; // The folder has not been created yet
  }
};

export const savePdf = async (doc: jsPDF, name: string, savePath: string) => {
  const fileName = `${cleanName(name) || formatTimestamp()}.pdf`;
  if (!Capacitor.isNativePlatform()) {
    doc.save(fileName);
    return;
  }

  const folder =
    savePath.split("/").map(cleanName).filter(Boolean).join("/") ||
    STORAGE_FOLDER_NAME;

  if (await fileExists(folder, fileName)) {
    const { value } = await Dialog.confirm({
      title: "File exists",
      message: `Replace ${fileName}?`,
      okButtonTitle: "Replace",
      cancelButtonTitle: "Cancel",
    });
    if (!value) return;
  }

  let uri: string;
  try {
    const result = await Filesystem.writeFile({
      path: `${folder}/${fileName}`,
      data: await toBase64(doc.output("blob")),
      directory: Directory.Documents,
      recursive: true,
    });
    uri = result.uri;
  } catch (error) {
    console.error("Error writing PDF", error);
    await Dialog.alert({
      title: "Could not save",
      message:
        "The PDF was not saved. Check storage space and permission, then try again.",
    });
    return;
  }

  await Dialog.alert({
    title: "PDF saved",
    message: `Documents/${folder}/${fileName}`,
  });
  try {
    await FileOpener.open({ filePath: uri, contentType: "application/pdf" });
  } catch (error) {
    // The file is saved; the device just has no PDF viewer
    console.warn("Could not open PDF", error);
  }
};
