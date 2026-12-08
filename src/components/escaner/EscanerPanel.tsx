import Feather from '@expo/vector-icons/Feather';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';

import { BarcodeScannerModal, type ScanHandlerResult } from '@/components/escaner/BarcodeScannerModal';
import { Badge } from '@/components/ui/Badge';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useIsDesktop } from '@/hooks/useAdaptive';
import { isPairingCode, normalizePairingCode, parsePairingPayload } from '@/lib/scanner';
import { palette } from '@/lib/theme';
import { usePairingStore } from '@/stores/pairing';

function splitCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/**
 * Vinculación del celular con la PC.
 *
 * La cámara sólo se monta al tocar "Vincular Celular" y se desmonta apenas se
 * lee el QR (o al cerrar el cuadro). El escaneo de productos vive en Caja.
 */
export function EscanerPanel() {
  const desktop = useIsDesktop();

  const remoteCode = usePairingStore((store) => store.remoteCode);
  const remoteKioscoId = usePairingStore((store) => store.remoteKioscoId);
  const pairingLoading = usePairingStore((store) => store.loading);
  const pairingError = usePairingStore((store) => store.error);
  const resolverCodigo = usePairingStore((store) => store.resolverCodigo);
  const clearRemote = usePairingStore((store) => store.clearRemote);

  const [codeInput, setCodeInput] = useState(remoteCode);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setCodeInput(remoteCode);
  }, [remoteCode]);

  const connect = async (raw?: string): Promise<boolean> => {
    const candidate = normalizePairingCode(raw ?? codeInput);
    if (!isPairingCode(candidate)) {
      setLocalError('El código tiene 6 caracteres (letras y números).');
      return false;
    }

    setLocalError(null);
    const kiosco = await resolverCodigo(candidate);
    if (!kiosco) return false;

    setCodeInput(candidate);
    setPairingOpen(false);
    return true;
  };

  const handlePairingScan = async (raw: string): Promise<ScanHandlerResult> => {
    const code = parsePairingPayload(raw);
    if (!code) {
      return { accepted: false, message: 'Ese QR no es un código de vinculación.' };
    }

    const linked = await connect(code);
    return linked
      ? { accepted: true }
      : { accepted: false, message: 'No pudimos vincular. Revisá que la PC tenga la sesión activa.' };
  };

  if (remoteCode && remoteKioscoId) {
    return (
      <View className="gap-3">
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Badge tone="primary">Vinculado</Badge>
          <Button
            label="Desvincular"
            variant="secondary"
            size="sm"
            onPress={() => {
              setPairingOpen(false);
              clearRemote();
            }}
            icon={<Feather name="x" size={13} color={palette.fg} />}
          />
        </View>

        <View className="items-center gap-1 border-[3px] border-black bg-[#DCFCE7] px-4 py-3">
          <Text className="font-pixel text-pixel-2xs uppercase text-[#14532D]">
            Código vinculado
          </Text>
          <Text selectable className="font-mono-bold text-3xl tracking-[5px] text-[#14532D]">
            {splitCode(remoteCode)}
          </Text>
        </View>

        <Text className="font-body text-xs leading-5 text-muted">
          Escaneá productos desde{' '}
          <Text className="font-body-semibold text-fg">Caja</Text>. Si la PC está apagada o sin
          internet, la caja del celular sigue funcionando de forma individual.
        </Text>
      </View>
    );
  }

  const error = localError ?? pairingError;

  return (
    <View className="gap-3">
      {desktop ? (
        <Banner tone="info" title="Estás en la PC">
          Esta parte está pensada para el celular. En la PC, activá la sesión desde Caja → Escáner.
        </Banner>
      ) : null}

      <View className="items-center gap-1">
        <View className="mb-1 h-11 w-11 items-center justify-center border-[3px] border-black bg-accent">
          <Feather name="camera" size={20} color={palette.ink} />
        </View>
        <Text className="text-center font-pixel text-pixel-xs uppercase text-fg">Vincular con la PC</Text>
        <Text className="text-center font-body text-xs leading-5 text-muted">
          En la PC abrí Caja → Escáner y escaneá el QR que aparece. También podés escribir el código
          de 6 caracteres.
        </Text>
      </View>

      {error ? <Banner tone="danger">{error}</Banner> : null}

      <Input
        label="Código de la PC"
        value={codeInput}
        onChangeText={(text) => setCodeInput(normalizePairingCode(text))}
        placeholder="ABC123"
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={6}
        returnKeyType="go"
        onSubmitEditing={() => void connect()}
        inputClassName="font-mono-bold"
        style={{ fontSize: 24, letterSpacing: 8, textAlign: 'center' }}
      />

      <Button
        label="Conectar"
        onPress={() => void connect()}
        loading={pairingLoading}
        disabled={!isPairingCode(codeInput)}
        fullWidth
        size="lg"
        icon={<Feather name="link" size={16} color={palette.ink} />}
      />

      <Button
        label="Vincular Celular"
        variant="accent"
        onPress={() => setPairingOpen(true)}
        disabled={pairingLoading}
        fullWidth
        size="lg"
        icon={<Feather name="camera" size={16} color={palette.ink} />}
      />

      <Text className="text-center font-body text-2xs leading-5 text-muted">
        La PC y el celular usan la misma cuenta. La cámara de este cuadro se cierra sola al leer el
        QR.
      </Text>

      {pairingOpen ? (
        <BarcodeScannerModal
          visible
          onClose={() => setPairingOpen(false)}
          onScan={handlePairingScan}
          title="Vincular celular"
          hint="Apuntá al QR de vinculación que muestra la PC."
        />
      ) : null}
    </View>
  );
}
