/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { DescriptionTemplateSelector } from '@/components/TemplateSelector';
import { Textarea } from '@/components/ui/textarea';

interface DescriptionFieldProps {
  value: string;
  onChange(value: string): void;
}

export function DescriptionField({ value, onChange }: DescriptionFieldProps) {
  return (
    <div className="space-y-2">
      <Textarea
        aria-label="Description"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={5}
      />
      <DescriptionTemplateSelector onSelect={onChange} />
    </div>
  );
}
