import { Image, Text, View } from "@react-pdf/renderer";
import type { ComponentProps } from "react";
import { s } from "./theme";

type BoxStyle = Exclude<ComponentProps<typeof View>["style"], undefined | unknown[]>;

/** Formato por bytes mágicos; null si no es JPEG ni PNG (p. ej. una página de error guardada como imagen). */
export function imageFormat(buf: Buffer): "png" | "jpg" | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  return null;
}

/** Fuente para `<Image>`, o null si el búfer no es JPEG ni PNG. */
export function imageSource(data: Buffer | null): { data: Buffer; format: "png" | "jpg" } | null {
  const format = data ? imageFormat(data) : null;
  return data && format ? { data, format } : null;
}

/** Imagen ajustada (contain) a su caja, o el marcador «Imagen no disponible» (sin imagen o inválida). */
export function Picture({ data, missing, style }: { data: Buffer | null; missing: string; style: BoxStyle }) {
  const src = imageSource(data);
  if (!src) {
    return (
      <View style={[s.placeholder, style]}>
        <Text style={s.placeholderText}>{missing}</Text>
      </View>
    );
  }
  return (
    <View style={[{ position: "relative" }, style]}>
      {/* Absoluta: la caja la dimensiona el layout, nunca el tamaño intrínseco de la imagen. */}
      <Image
        src={src}
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, objectFit: "contain" }}
      />
    </View>
  );
}
