import React, { useState } from 'react';
import { ChevronDown, Code, Image as ImageIcon, LayoutDashboard, PenTool, Cpu } from 'lucide-react';
import type { Tool } from '../types';
import './ModelPicker.css';

interface ModelPickerProps {
  tools: Tool[];
  config: Record<string, string>;
  updateConfig: (specialty: string, toolId: string) => void;
}

const SPECIALTIES = [
  { id: 'code', label: 'CODE', icon: Code },
  { id: 'images', label: 'IMAGES', icon: ImageIcon },
  { id: 'reasoning', label: 'REASON', icon: LayoutDashboard },
  { id: 'writing', label: 'WRITE', icon: PenTool },
  { id: 'local-private', label: 'LOCAL', icon: Cpu },
];

export function ModelPicker({ tools, config, updateConfig }: ModelPickerProps) {
  const [activeDropdown, setActiveDropdown] = useState<string | null>(null);

  const getActiveTool = (specialtyId: string) => {
    const configuredId = config[specialtyId];
    if (configuredId) {
      const tool = tools.find(t => t.id === configuredId);
      if (tool) return tool;
    }
    // If not configured, just try to find ANY connected tool with this specialty.
    return tools.find(t => t.specialty === specialtyId && t.status === 'connected') || null;
  };

  const getAvailableTools = () => {
    return tools.filter(t => t.status === 'connected');
  };

  return (
    <div className="model-picker-container">
      <div className="chips-row">
        {SPECIALTIES.map(specialty => {
          const activeTool = getActiveTool(specialty.id);
          const Icon = specialty.icon;
          const isDropdownOpen = activeDropdown === specialty.id;
          
          return (
            <div key={specialty.id} className="chip-wrapper">
              <button 
                className={`specialty-chip ${isDropdownOpen ? 'active' : ''}`}
                onClick={() => setActiveDropdown(isDropdownOpen ? null : specialty.id)}
              >
                <Icon size={12} className="chip-icon" />
                <span className="chip-label">{specialty.label}</span>
                <span className="chip-value">
                  {activeTool ? activeTool.name : 'NONE'}
                </span>
                <ChevronDown size={12} className="chip-chevron" />
              </button>
              
              {isDropdownOpen && (
                <div className="chip-dropdown glass-panel animate-fade-in">
                  {getAvailableTools().length === 0 && (
                    <div className="dropdown-empty">NO TOOLS CONNECTED</div>
                  )}
                  {getAvailableTools().map(tool => (
                    <button 
                      key={tool.id} 
                      className={`dropdown-item ${activeTool?.id === tool.id ? 'selected' : ''}`}
                      onClick={() => {
                        updateConfig(specialty.id, tool.id);
                        setActiveDropdown(null);
                      }}
                    >
                      {tool.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      
      <div 
        className={`dropdown-overlay ${activeDropdown ? 'visible' : ''}`} 
        onClick={() => setActiveDropdown(null)} 
      />
    </div>
  );
}
