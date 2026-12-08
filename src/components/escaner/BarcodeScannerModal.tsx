import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { SCAN_COOLDOWN_MS, createScanGate, normalizeBarcode } from '@/lib/scanner';

const BARCODE_TYPES = [
  'ean13',
  'ean8',
  'upc_a',
  'upc_e',
  'code128',
  'code39',
  'code93',
  'itf14',
  'codabar',
  'qr',
] as const;

export type ScanHandlerResult = {
  accepted: boolean;
  message?: string;
};

type BarcodeScannerModalProps = {
  visible: boolean;
  onClose: () => void;
  /** El dueño del cooldown decide si la lectura se procesa o se ignora. */
  onScan: (code: string) => ScanHandlerResult | Promise<ScanHandlerResult>;
  title?: string;
  hint?: string;
};

/**
 * Cámara temporal para leer códigos. Sólo se monta cuando el usuario la abre y
 * se desmonta al cerrar, para no dejar `CameraView` activo en segundo plano.
 */
export function BarcodeScannerModal({
  visible,
  onClose,
  onScan,
  title = 'Escanear código',
  hint = 'Apuntá al código de barras del producto.',
}: BarcodeScannerModalProps) {
  useKeepAwake();

  const [permission, requestPermission] = useCameraPermissions();
  const [message, setMessage] = useState<string | null>(null);
  const askedRef = useRef(false);
  const busyRef = useRef(false);
  // La cámara repite el mismo frame: este gate evita llamar a onScan en ráfaga.
  const frameGateRef = useRef(createScanGate(SCAN_COOLDOWN_MS));

  useEffect(() => {
    if (!visible) {
      askedRef.current = false;
      setMessage(null);
      return;
    }

    frameGateRef.current.reset();

    if (!permission || permission.granted || askedRef.current) return;
    askedRef.current = true;
    void requestPermission();
  }, [permission, requestPermission, visible]);

  const handleScan = useCallback(
    async (raw: string) => {
      const code = normalizeBarcode(raw);
      if (!code || busyRef.current) return;
      if (!frameGateRef.current.shouldAccept(code)) return;

      busyRef.current = true;
      try {
        const result = await onScan(code);
        if (result.accepted) {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          onClose();
          return;
        }

        setMessage(result.message ?? 'Lectura ignorada.');
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      } finally {
        busyRef.current = false;
      }
    },
    [onClose, onScan],
  );

  const canScan = visible && Boolean(permission?.granted);

  return (
    <Modal
      visible={visible}
      onClose={onClose}
      title={title}
      subtitle={hint}
      size="md"
      footer={<Button label="Cancelar" variant="secondary" onPress={onClose} fullWidth />}
    >
      {message ? <Banner tone="warning">{message}</Banner> : null}

      <View className="relative overflow-hidden rounded-none border-[3px] border-black bg-black">
        {canScan ? (
          <CameraView
            style={{ height: 300 }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: [...BARCODE_TYPES] }}
            onBarcodeScanned={({ data }) => void handleScan(data)}
          />
        ) : (
          <View className="h-[300px] items-center justify-center gap-3 bg-elevated px-6">
            <Text className="text-center font-body text-sm text-muted">
              {permission?.granted
                ? 'La cámara se activa al abrir este cuadro.'
                : 'Necesitamos permiso para usar la cámara.'}
            </Text>
            {permission && !permission.granted ? (
              <Button label="Permitir cámara" onPress={() => void requestPermission()} />
            ) : null}
          </View>
        )}

        {canScan ? (
          <View className="pointer-events-none absolute inset-0 items-center justify-center">
            <View className="h-[110px] w-[80%] border-[3px] border-accent" />
            <Text className="mt-3 font-body text-2xs text-white">Apuntá al código</Text>
          </View>
        ) : null}
      </View>

      <Text className="text-center font-body text-2xs leading-5 text-muted">
        La cámara se cierra automáticamente al leer un código.
      </Text>
    </Modal>
  );
}
