import { createTheme } from '@mui/material/styles';

export const hexagonColors = {
  background: '#000000', // $hexagon-color-background
  foreground: '#222222', // $hexagon-color-foreground
  section: '#333333', // $hexagon-color-section
  text: '#ffffff', // $hexagon-color-text
  textMuted: '#cbb295', // $hexagon-color-text-muted
  primary: '#e8c446', // --color-button-active
  primaryLight: '#f5e5ae', // shifted from primary
  primaryDark: '#e1ac00', // shifted from primary
  secondary: '#ffee95', // $hexagon-color-link, used as secondary
  secondaryLight: '#fff6c7', // shifted from secondary
  secondaryDark: '#d9c355', // shifted from secondary
};

export const theme = createTheme({
  palette: {
    mode: 'dark',
    background: {
      default: hexagonColors.background,
      // paper: hexagonColors.section,
      paper: hexagonColors.foreground,
    },
    primary: {
      main: hexagonColors.primary,
      light: hexagonColors.primaryLight,
      dark: hexagonColors.primaryDark,
      contrastText: hexagonColors.text,
    },
    secondary: {
      main: hexagonColors.secondary,
      light: hexagonColors.secondaryLight,
      dark: hexagonColors.secondaryDark,
      contrastText: hexagonColors.text,
    },
    text: {
      primary: hexagonColors.text,
      secondary: hexagonColors.textMuted,
    },
  },
  components: {
    MuiCard: {
      styleOverrides: {
        root: {
          boxShadow: '0px 4px 20px rgba(0, 0, 0, 0.2)',
        },
      },
    },
    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          backgroundColor: '#000',
          color: '#fff',
        },
        arrow: {
          color: '#000',
        },
      },
    },
    MuiDivider: {
      styleOverrides: {
        root: {
          backgroundColor: hexagonColors.section,
        },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: {
          borderBottom: `1px solid ${hexagonColors.section}`,
        },
      },
    },
  },
  typography: {
    fontFamily: 'Verdana, Noto Sans, sans-serif',
  },
});
