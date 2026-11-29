import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";

const formSchema = z.object({
  oneTimeCode: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{8}$/, "One-time code must be exactly 8 letters"),
});

type FormData = z.infer<typeof formSchema>;

interface Props {
  deviceId?: number;
  emailId?: string;
  onSuccess?: () => void;
  mode?: 'register' | 'reconnect';
}

export default function DeviceRegistration({ deviceId, emailId, onSuccess, mode = 'register' }: Props) {
  const [isLoading, setIsLoading] = useState(false);
  const [registeredEmailId, setRegisteredEmailId] = useState<string | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const form = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      oneTimeCode: "",
    },
  });

  async function onSubmit(values: FormData) {
    setIsLoading(true);
    try {
      const code = values.oneTimeCode.trim().toLowerCase();
      if (mode === "reconnect" && deviceId) {
        const response = await api<{ emailId: string }>(`/api/device/${deviceId}/reconnect`, {
          method: "POST",
          json: { oneTimeCode: code },
        });
        toast({
          title: "Device reconnected",
          description: `Your device is reconnected and still uses ${response.emailId}`,
        });
        setRegisteredEmailId(response.emailId);
      } else {
        const response = await api<{ emailId: string }>("/api/device/register", {
          method: "POST",
          json: { oneTimeCode: code },
        });
        toast({
          title: "Device registered",
          description: `Your delivery email address is: ${response.emailId}`,
        });
        setRegisteredEmailId(response.emailId);
      }
      form.reset();
      queryClient.invalidateQueries({ queryKey: ["/api/devices"] });
      onSuccess?.();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to register device",
      });
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {mode === 'reconnect' ? 'Reconnect Device' : 'Device Registration'}
        </CardTitle>
        <CardDescription>
          {mode === 'reconnect'
            ? `Reconnect your reMarkable device using the same email address: ${emailId}`
            : 'Register your reMarkable device to enable email delivery'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="oneTimeCode"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>One-time Code</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      placeholder="Enter code from my.remarkable.com"
                      autoComplete="off"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <p className="text-sm text-muted-foreground">
              Get a one-time code from{" "}
              <a
                className="text-blue-500 hover:underline"
                target="_blank"
                rel="noopener noreferrer"
                href="https://my.remarkable.com/device/mobile/connect"
              >
                my.remarkable.com/device/mobile/connect
              </a>
            </p>

            <Button type="submit" disabled={isLoading}>
              {mode === 'reconnect' ? 'Reconnect Device' : 'Register Device'}
            </Button>

            {registeredEmailId && (
              <div className="mt-4 p-4 bg-muted rounded-lg">
                <p className="text-sm font-medium">
                  Your delivery email address:
                </p>
                <p className="text-sm font-mono mt-1">{registeredEmailId}</p>
              </div>
            )}
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}