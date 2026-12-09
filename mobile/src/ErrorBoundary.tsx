import React from 'react';
import { View, Text, ScrollView, TouchableOpacity } from 'react-native';

type State = { error: Error | null; stack: string };

// Render-time crash vandha app force-close aagama, error + JS stack-a screen-la kaattum.
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null, stack: '' };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string }) {
    console.warn('[ErrorBoundary]', error?.message, error?.stack);
    this.setState({ stack: info?.componentStack || '' });
  }

  render() {
    if (!this.state.error) return this.props.children;
    const jsStack = String(this.state.error?.stack || '')
      .split('\n')
      .slice(0, 16)
      .map((l) => l.trim())
      .join('\n');
    return (
      <View style={{ flex: 1, backgroundColor: '#fff', padding: 20, paddingTop: 60 }}>
        <Text style={{ fontSize: 18, fontWeight: '700', color: '#b91c1c' }}>Something went wrong</Text>
        <Text style={{ marginTop: 8, color: '#111' }}>{String(this.state.error?.message)}</Text>
        <ScrollView style={{ marginTop: 12, flex: 1 }}>
          <Text style={{ fontSize: 11, fontWeight: '700', color: '#111' }}>JS stack:</Text>
          <Text selectable style={{ fontSize: 10, color: '#333' }}>{jsStack}</Text>
          <Text style={{ fontSize: 11, fontWeight: '700', color: '#111', marginTop: 10 }}>Component stack:</Text>
          <Text selectable style={{ fontSize: 10, color: '#555' }}>{this.state.stack}</Text>
        </ScrollView>
        <TouchableOpacity
          onPress={() => this.setState({ error: null, stack: '' })}
          style={{ backgroundColor: '#7c3aed', padding: 14, borderRadius: 10, alignItems: 'center', marginTop: 12 }}>
          <Text style={{ color: '#fff', fontWeight: '700' }}>Try again</Text>
        </TouchableOpacity>
      </View>
    );
  }
}