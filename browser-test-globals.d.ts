// Variables que la prueba de navegador agrega a la página para observarla.
interface Window {
  cspViolations: string[];
  turnBeeps: number;
  moves: string[];
  look: (visible: boolean) => void;
}
