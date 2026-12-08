import qrCodeFactory from 'qrcode-generator';
import { useMemo } from 'react';
import { View } from 'react-native';

import { cn } from '@/lib/cn';

type PixelQRProps = {
  value: string;
  size?: number;
  className?: string;
};

/**
 * QR dibujado con Views (sin SVG ni Canvas) para mantener el look pixelado y
 * que funcione igual en web, Android e iOS. Se usa para vincular el celular.
 */
export function PixelQR({ value, size = 160, className }: PixelQRProps) {
  const matrix = useMemo(() => {
    const qr = qrCodeFactory(0, 'M');
    qr.addData(value);
    qr.make();
    const count = qr.getModuleCount();
    const cells: boolean[] = [];

    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        cells.push(qr.isDark(row, col));
      }
    }

    return { count, cells };
  }, [value]);

  const quietZone = 4;
  const total = matrix.count + quietZone * 2;
  const cellSize = size / total;
  const offset = quietZone * cellSize;

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={`Código QR de vinculación: ${value}`}
      className={cn('overflow-hidden border-[3px] border-black bg-white', className)}
      style={{ width: size, height: size }}
    >
      {matrix.cells.map((dark, index) => {
        if (!dark) return null;
        const row = Math.floor(index / matrix.count);
        const col = index % matrix.count;

        return (
          <View
            key={index}
            style={{
              position: 'absolute',
              top: Math.round(offset + row * cellSize),
              left: Math.round(offset + col * cellSize),
              // Redondeamos hacia arriba para evitar líneas blancas entre módulos.
              width: Math.ceil(cellSize),
              height: Math.ceil(cellSize),
              backgroundColor: '#000000',
            }}
          />
        );
      })}
    </View>
  );
}
